import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { Crop } from '../api/types';
import { areaPlanInput, planFormAreaIntent, planFormHarvestStart, planFormIssue, planFormProblem, planFormStartDates, plantingDateFromHarvestStart, plantsPerSqmOf, validatePlanForm } from '../pages/planFormRules';
import { isActualOnlyPlan } from '../planting-plans/plantingPlanActualDates';
import { createEmptyMobileCreateForm, type MobileCreateFormState } from '../pages/plantingPlansUtils';
import { testMeasurements } from './helpers/measurements';

const t = ((key: string, options?: Record<string, unknown>) => (
  key === 'plantingPlans:placeholders.maxKeyword' ? 'max' : options ? `${key} ${JSON.stringify(options)}` : key
)) as unknown as TFunction;
const anySeason = { bounds: null, contains: () => true };
const form = (values: Partial<MobileCreateFormState>): MobileCreateFormState => ({
  ...createEmptyMobileCreateForm(), crop: '1', bed: '2', planting_date: '15.05.2026', ...values,
});

describe('planting-plan form rules shared by the plans page and Graphic (#1637)', () => {
  it('requires crop, bed and planting date and a parseable date', () => {
    expect(planFormProblem(form({ crop: '' }), undefined, anySeason, 'de-DE', t))
      .toMatch(/^plantingPlans:validation.requiredFields/);
    expect(planFormProblem(form({ planting_date: '31.02.x' }), undefined, anySeason, 'de-DE', t))
      .toBe('plantingPlans:validation.plantingDateRequired');
    expect(planFormProblem(form({}), undefined, anySeason, 'de-DE', t)).toBeNull();
  });

  it('keeps the planting date within the selected season', () => {
    const season = { bounds: { startLabel: '1.1.2027', endLabel: '31.12.2027' }, contains: () => false };
    expect(planFormProblem(form({}), undefined, season, 'de-DE', t))
      .toMatch(/^plantingPlans:validation.plantingDateOutsideSeason/);
  });

  it('rejects unreadable numbers but accepts the max keyword, except for individual plans', () => {
    expect(planFormProblem(form({ area_m2: 'viel' }), undefined, anySeason, 'de-DE', t)).toBe('plantingPlans:errors.save');
    expect(planFormProblem(form({ area_m2: 'max' }), undefined, anySeason, 'de-DE', t)).toBeNull();
    expect(planFormProblem(form({ area_m2: 'maximum' }), undefined, anySeason, 'de-DE', t)).toBeNull();
    expect(planFormProblem(form({ area_m2: 'viel' }), undefined, anySeason, 'de-DE', t, { individual: true })).toBeNull();
  });

  it('sends the field edited last, plants only when chosen or alone', () => {
    expect(areaPlanInput(form({ area_m2: '2,5', plants_count: '40' }), null, testMeasurements(), t))
      .toEqual({ area_input_value: 2.5, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: '2,5', plants_count: '40' }), 'plants_count', testMeasurements(), t))
      .toEqual({ area_input_value: 40, area_input_unit: 'PLANTS' });
    expect(areaPlanInput(form({ plants_count: '40' }), null, testMeasurements(), t))
      .toEqual({ area_input_value: 40, area_input_unit: 'PLANTS' });
    expect(areaPlanInput(form({ plants_count: '40' }), null, testMeasurements(), t, [], 10))
      .toEqual({ area_input_value: 40, area_input_unit: 'PLANTS' });
  });

  it('uses the resolved free area for blank or max inputs, and stays empty when no bed area exists (#3310)', () => {
    expect(areaPlanInput(form({ area_m2: '' }), null, testMeasurements(), t, [], 10))
      .toEqual({ area_input_value: 10, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: 'max' }), null, testMeasurements(), t, [], 10))
      .toEqual({ area_input_value: 10, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: ' MAX ' }), null, testMeasurements(), t, [], 4.5))
      .toEqual({ area_input_value: 4.5, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: '', plants_count: '40' }), 'area_m2', testMeasurements(), t, [], 7.5))
      .toEqual({ area_input_value: 7.5, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: 'max', plants_count: '40' }), null, testMeasurements(), t, [], 7.5))
      .toEqual({ area_input_value: 7.5, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: 'max' }), null, testMeasurements(), t)).toEqual({});
    expect(areaPlanInput(form({ area_m2: '' }), null, testMeasurements(), t)).toEqual({});

    expect(planFormAreaIntent(form({ area_m2: '' }), null, testMeasurements(), t)).toEqual({ kind: 'auto' });
    expect(planFormAreaIntent(form({ area_m2: 'max' }), null, testMeasurements(), t)).toEqual({ kind: 'auto' });
    expect(planFormAreaIntent(form({ area_m2: '', plants_count: '40' }), null, testMeasurements(), t))
      .toEqual({ kind: 'plants', plantsCount: 40 });
    expect(planFormAreaIntent(form({ area_m2: '', plants_count: '40' }), null, testMeasurements(), t, [], { plantsFromRows: true }))
      .toEqual({ kind: 'auto' });
    expect(planFormAreaIntent(form({ area_m2: '', plants_count: '40' }), 'area_m2', testMeasurements(), t))
      .toEqual({ kind: 'auto' });
  });

  it('sends an area in square feet exactly (#3231)', () => {
    const us = testMeasurements('us_customary', 'en-US');
    expect(areaPlanInput(form({ area_m2: '50' }), null, us, t)).toEqual({ area_usage_sqm: 4.645152 });
    expect(areaPlanInput(form({ area_m2: '107.64' }), null, us, t, [10]))
      .toEqual({ area_input_value: 10, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: '' }), null, us, t, [], 23.22576))
      .toEqual({ area_usage_sqm: 23.22576 });
    expect(areaPlanInput(form({ plants_count: '900' }), null, us, t))
      .toEqual({ area_input_value: 900, area_input_unit: 'PLANTS' });
  });

  it('reads a positive plant density only', () => {
    expect(plantsPerSqmOf({ plants_per_m2: 4 } as never)).toBe(4);
    expect(plantsPerSqmOf({ plants_per_m2: 0 } as never)).toBeNull();
    expect(plantsPerSqmOf(undefined)).toBeNull();
  });
});

describe('validatePlanForm (#2711)', () => {
  it('returns all invalid field errors at once for area plans', () => {
    const result = validatePlanForm(
      form({
        crop: '',
        bed: '',
        planting_date: '',
        area_m2: 'abc',
        plants_count: 'xyz',
      }),
      undefined,
      anySeason,
      'de-DE',
      t,
    );
    expect(result.recordableStartMessage).toBeNull();
    expect(result.fieldErrors).toEqual({
      crop: 'plantingPlans:validation.cropRequired',
      bed: 'plantingPlans:validation.bedRequired',
      planting_date: 'plantingPlans:validation.plantingDateRequired',
      area_m2: 'common:validation.invalidNumberExample',
      plants_count: 'common:validation.invalidNumberExample',
    });
  });

  it('validates explicit propagation sowing date and respects requiresBed / hideAreaAndPlants / plantsFromRows', () => {
    const result = validatePlanForm(
      form({
        bed: '',
        cultivation_type: 'pre_cultivation',
        planned_propagation_start_date: '2026-04-01',
        sowing_date: '',
        area_m2: 'bad',
        plants_count: 'bad',
      }),
      { id: 1, name: 'Tomate', cultivation_types: ['pre_cultivation'], propagation_duration_days: 20 } as never,
      anySeason,
      'de-DE',
      t,
      { requiresBed: false, hideAreaAndPlants: true, plantsFromRows: true },
    );
    expect(result.fieldErrors).toEqual({
      sowing_date: 'plantingPlans:validation.sowingDateRequired',
    });
  });

  it('validates cultivation_type and exact count or max for individual placements', () => {
    const invalid = validatePlanForm(
      form({ cultivation_type: '', plants_count: '2,5' }),
      undefined,
      anySeason,
      'de-DE',
      t,
      { individual: true },
    );
    expect(invalid.fieldErrors).toEqual({
      cultivation_type: 'plantingPlans:validation.cultivationTypeRequired',
      plants_count: 'fields:individualPlants.exactCountRequired',
    });

    const validMax = validatePlanForm(
      form({ cultivation_type: 'direct_sowing', plants_count: 'max' }),
      undefined,
      anySeason,
      'de-DE',
      t,
      { individual: true },
    );
    expect(validMax.fieldErrors).toEqual({});

    const validCount = validatePlanForm(
      form({ cultivation_type: 'direct_sowing', plants_count: '5' }),
      undefined,
      anySeason,
      'de-DE',
      t,
      { individual: true },
    );
    expect(validCount.fieldErrors).toEqual({});
  });

  it('flags recordable planned starts before the season on planting_date and recordableStartMessage', () => {
    const season = {
      bounds: { startLabel: '1.1.2027', endLabel: '31.12.2027' },
      contains: () => false,
      recordable: { label: '2027', isRecordable: () => true },
    };
    const result = validatePlanForm(form({}), undefined, season, 'de-DE', t);
    expect(result.recordableStartMessage).toBe('plantingPlans:validation.plannedStartBeforeSeason.sowing {"season":"2027"}');
    expect(result.fieldErrors).toEqual({
      planting_date: 'plantingPlans:validation.plannedStartBeforeSeason.sowing {"season":"2027"}',
    });
  });
});

describe('a planted date before the season (#2772)', () => {
  const closed = { startLabel: '1.1.2027', endLabel: '31.12.2027' };
  const season = (isRecordable: boolean) => ({
    bounds: closed, contains: () => false, recordable: { label: '2027', isRecordable: () => isRecordable },
  });

  it('offers a start that already happened as the recorded one', () => {
    expect(planFormIssue(form({}), undefined, season(true), 'de-DE', t)).toEqual({
      message: 'plantingPlans:validation.plannedStartBeforeSeason.sowing {"season":"2027"}', recordableStart: true,
    });
  });

  it('keeps the plain season error for a date that cannot be recorded', () => {
    const issue = planFormIssue(form({}), undefined, season(false), 'de-DE', t);
    expect(issue?.recordableStart).toBe(false);
    expect(issue?.message).toMatch(/^plantingPlans:validation.plantingDateOutsideSeason/);
  });

  it('skips the season check once the date is taken over as the recorded start', () => {
    expect(planFormIssue(form({ records_actual_start: true }), undefined, season(true), 'de-DE', t)).toBeNull();
  });

  it('refuses a taken-over start that has not happened yet (#3205)', () => {
    const future = form({ records_actual_start: true, planting_date: '15.05.2099' });
    const result = validatePlanForm(future, undefined, season(true), 'de-DE', t);
    expect(result.fieldErrors).toEqual({ planting_date: 'plantingPlans:actualDates.futureDate' });
    expect(result.futureActualMessage).toBe('plantingPlans:actualDates.futureDate');
    expect(validatePlanForm({ ...future, records_actual_start: false }, undefined, anySeason, 'de-DE', t).fieldErrors)
      .toEqual({});
  });

  it('sends a taken-over date as the actual start and no planned date', () => {
    expect(planFormStartDates(form({}), undefined)).toEqual({ planting_date: '2026-05-15' });
    expect(planFormStartDates(form({ records_actual_start: true }), undefined))
      .toEqual({ planting_date: null, actual_sowing_date: '2026-05-15' });
  });
});

describe('a plan with only actual dates (#3486)', () => {
  const plantingError = (planting_date: string) => validatePlanForm(
    form({ planting_date }), undefined, anySeason, 'de-DE', t, { plannedDateOptional: true },
  ).fieldErrors.planting_date;

  it('needs no planned date, but a valid one once entered', () => {
    expect(plantingError('')).toBeUndefined();
    expect(plantingError('31.2.2026')).toBe('plantingPlans:validation.plantingDateRequired');
  });

  it('leaves the empty planned date out of the request', () => {
    expect(planFormStartDates(form({ planting_date: '' }), undefined)).toEqual({});
  });

  it('means actual dates and no planned start', () => {
    expect(isActualOnlyPlan({ planting_date: null, actual_sowing_date: '2026-05-01' })).toBe(true);
    expect(isActualOnlyPlan({ planting_date: null, actual_transplanting_date: '2026-05-01' })).toBe(true);
    expect(isActualOnlyPlan({ planting_date: '2026-05-01', actual_sowing_date: '2026-05-01' })).toBe(false);
    expect(isActualOnlyPlan({ planting_date: null })).toBe(false);
  });
});

describe('localized editable dates in plan form rules (#3073)', () => {
  it('accepts NL dashes and FR slashes and converts them to ISO start dates', () => {
    expect(planFormProblem(form({ planting_date: '31-1-2026' }), undefined, anySeason, 'nl-NL', t, { language: 'nl' })).toBeNull();
    expect(planFormStartDates(form({ planting_date: '31-1-2026' }), undefined, 'nl')).toEqual({ planting_date: '2026-01-31' });

    expect(planFormProblem(form({ planting_date: '31/1/2026' }), undefined, anySeason, 'fr-FR', t, { language: 'fr' })).toBeNull();
    expect(planFormStartDates(form({ planting_date: '31/1/2026' }), undefined, 'fr')).toEqual({ planting_date: '2026-01-31' });
  });

  it('reads slash dates as day, month, year in English and still allows dots and dashes', () => {
    expect(validatePlanForm(form({ planting_date: '1/2/2006' }), undefined, anySeason, 'en-US', t, { language: 'en' }).fieldErrors.planting_date)
      .toBeUndefined();
    expect(planFormProblem(form({ planting_date: '1/2/2006' }), undefined, anySeason, 'en-US', t, { language: 'en' }))
      .toBeNull();
    expect(planFormStartDates(form({ planting_date: '1/2/2006' }), undefined, 'en')).toEqual({ planting_date: '2006-02-01' });
    expect(validatePlanForm(form({ planting_date: '31/4/2006' }), undefined, anySeason, 'en-US', t, { language: 'en' }).fieldErrors.planting_date)
      .toBe('plantingPlans:validation.plantingDateRequired');
    expect(planFormStartDates(form({ planting_date: '31.1.2026' }), undefined, 'en')).toEqual({ planting_date: '2026-01-31' });
    expect(planFormStartDates(form({ planting_date: '31-1-2026' }), undefined, 'en')).toEqual({ planting_date: '2026-01-31' });
  });
});

describe('individual plants with actual-only start date (#3105)', () => {
  it('offers recordableStartMessage and emits actual start without planting_date', () => {
    const season = {
      bounds: { startLabel: '1.3.2026', endLabel: '28.2.2027' },
      contains: (iso: string | null) => Boolean(iso && iso >= '2026-03-01' && iso <= '2027-02-28'),
      recordable: {
        label: '2026/27',
        isRecordable: (iso: string) => iso < '2026-03-01',
      },
    };
    const draft = form({
      bed: 'individual_parcel:11',
      cultivation_type: 'purchased_transplant',
      planting_date: '19.12.2022',
      plants_count: '4',
    });
    const before = validatePlanForm(draft, undefined, season, 'de-DE', t, { individual: true });
    expect(before.recordableStartMessage).toBe('plantingPlans:validation.plannedStartBeforeSeason.transplanting {"season":"2026/27"}');

    const recorded = { ...draft, records_actual_start: true };
    const after = validatePlanForm(recorded, undefined, season, 'de-DE', t, { individual: true });
    expect(after.fieldErrors).toEqual({});
    expect(planFormStartDates(recorded, undefined)).toEqual({
      planting_date: null,
      actual_transplanting_date: '2022-12-19',
    });
  });

  it('reports missing individual fields at each affected field', () => {
    const result = validatePlanForm(
      form({ crop: '', bed: '', cultivation_type: '', planting_date: '', plants_count: '0' }),
      undefined,
      anySeason,
      'de-DE',
      t,
      { individual: true },
    );
    expect(result.fieldErrors).toMatchObject({
      crop: 'plantingPlans:validation.cropRequired',
      bed: 'plantingPlans:validation.bedRequired',
      cultivation_type: 'plantingPlans:validation.cultivationTypeRequired',
      planting_date: 'plantingPlans:validation.plantingDateRequired',
      plants_count: 'fields:individualPlants.exactCountRequired',
    });
  });

  it("names a direct sowing's one date as its sowing date (#3208)", () => {
    const direct = { cultivation_type: 'direct_sowing' as const };
    const season = { bounds: { startLabel: '1.1.2027', endLabel: '31.12.2027' }, contains: () => false };
    expect(validatePlanForm(form({ ...direct, planting_date: '' }), undefined, anySeason, 'de-DE', t).fieldErrors)
      .toEqual({ planting_date: 'plantingPlans:validation.sowingDateRequired' });
    expect(validatePlanForm(form(direct), undefined, season, 'de-DE', t).fieldErrors.planting_date)
      .toMatch(/^plantingPlans:validation.sowingDateOutsideSeason/);
  });
});

describe('start of harvest in the plan form (#3212)', () => {
  const crop = {
    id: 1, name: 'Salat', growth_duration_pre_cultivation_days: 60,
    effective_growing_methods: [{ id: 7, name: 'Lang', growth_duration_days: 90 }],
  } as unknown as Crop;
  const saved = { crop: 1, planting_date: '2026-05-15', harvest_date: '2026-07-14' };

  it('follows the planting date until it is entered, then decides it', () => {
    expect(planFormHarvestStart(form({}), crop, undefined, 'de')).toEqual({ value: '14.07.2026', lock: null });
    expect(planFormHarvestStart(form({ planting_date: '' }), crop, undefined, 'de')).toEqual({ value: '', lock: null });
    const entered = form({ harvest_date: '10.08.2026' });
    expect(planFormHarvestStart(entered, crop, undefined, 'de')?.value).toBe('10.08.2026');
    expect(plantingDateFromHarvestStart(entered, crop, 'de')).toBe('11.06.2026');
    expect(plantingDateFromHarvestStart({ ...entered, growing_method: '7' }, crop, 'de')).toBe('12.05.2026');
  });

  it('keeps the planting date while the harvest start is blank or unreadable', () => {
    for (const harvest_date of ['', '10.']) {
      expect(plantingDateFromHarvestStart(form({ harvest_date }), crop, 'de')).toBe('15.05.2026');
    }
    expect(validatePlanForm(form({ harvest_date: '' }), crop, anySeason, 'de-DE', t).fieldErrors).toEqual({});
    expect(validatePlanForm(form({ harvest_date: '10.' }), crop, anySeason, 'de-DE', t).fieldErrors)
      .toEqual({ harvest_date: 'plantingPlans:actualDates.invalidDate' });
  });

  it('shows the locked date with its reason', () => {
    expect(planFormHarvestStart(form({ crop: '' }), undefined, undefined, 'de')).toEqual({ value: '', lock: 'noCrop' });
    expect(planFormHarvestStart(form({}), { id: 1, name: 'Neu' } as Crop, undefined, 'de'))
      .toEqual({ value: '', lock: 'missingGrowthDuration' });
    expect(planFormHarvestStart(form({}), crop, { ...saved, harvest_date: '2026-09-01', harvest_date_is_explicit: true }, 'de'))
      .toEqual({ value: '01.09.2026', lock: 'fixedHarvestDate' });
    expect(planFormHarvestStart(form({}), crop, { ...saved, actual_transplanting_date: '2026-05-16' }, 'de'))
      .toEqual({ value: '14.07.2026', lock: 'recordedFieldStart' });
    expect(planFormHarvestStart(form({ records_actual_start: true }), crop, undefined, 'de')?.lock).toBe('recordedFieldStart');
  });

  it('shows the calculated date for a fixed harvest that is released (#3371)', () => {
    const fixed = { ...saved, harvest_date: '2026-09-01', harvest_date_is_explicit: true };
    const released = form({ releases_harvest_date: true });
    expect(planFormHarvestStart(released, crop, fixed, 'de')).toEqual({ value: '14.07.2026', lock: null });
    // Another lock stays and names itself, on the calculated date.
    expect(planFormHarvestStart(released, crop, { ...fixed, actual_transplanting_date: '2026-05-16' }, 'de'))
      .toEqual({ value: '14.07.2026', lock: 'recordedFieldStart' });
    expect(planFormHarvestStart(released, { id: crop.id, name: 'Neu' } as Crop, fixed, 'de'))
      .toEqual({ value: '', lock: 'missingGrowthDuration' });
  });

  it('has no harvest start for a perennial', () => {
    expect(planFormHarvestStart(form({ planning_type: 'perennial' }), crop, undefined, 'de')).toBeNull();
    expect(planFormHarvestStart(form({}), { ...crop, planning_type: 'perennial' } as Crop, undefined, 'de')).toBeNull();
  });
});
