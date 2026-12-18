import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { areaPlanInput, planFormIssue, planFormProblem, planFormStartDates, plantsPerSqmOf } from '../pages/planFormRules';
import { createEmptyMobileCreateForm, type MobileCreateFormState } from '../pages/plantingPlansUtils';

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
    expect(planFormProblem(form({ area_m2: 'viel' }), undefined, anySeason, 'de-DE', t, { individual: true })).toBeNull();
  });

  it('sends the field edited last, plants only when chosen or alone', () => {
    expect(areaPlanInput(form({ area_m2: '2,5', plants_count: '40' }), null, 'de-DE', t))
      .toEqual({ area_input_value: 2.5, area_input_unit: 'M2' });
    expect(areaPlanInput(form({ area_m2: '2,5', plants_count: '40' }), 'plants_count', 'de-DE', t))
      .toEqual({ area_input_value: 40, area_input_unit: 'PLANTS' });
    expect(areaPlanInput(form({ plants_count: '40' }), null, 'de-DE', t))
      .toEqual({ area_input_value: 40, area_input_unit: 'PLANTS' });
    expect(areaPlanInput(form({ area_m2: 'max' }), null, 'de-DE', t)).toEqual({});
  });

  it('reads a positive plant density only', () => {
    expect(plantsPerSqmOf({ plants_per_m2: 4 } as never)).toBe(4);
    expect(plantsPerSqmOf({ plants_per_m2: 0 } as never)).toBeNull();
    expect(plantsPerSqmOf(undefined)).toBeNull();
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

  it('sends a taken-over date as the actual start and no planned date', () => {
    expect(planFormStartDates(form({}), undefined)).toEqual({ planting_date: '2026-05-15' });
    expect(planFormStartDates(form({ records_actual_start: true }), undefined))
      .toEqual({ planting_date: null, actual_sowing_date: '2026-05-15' });
  });
});

