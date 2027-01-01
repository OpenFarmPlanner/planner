import { describe, expect, it } from 'vitest';
import type { Crop, CultivationType, PlanCultivationType, PlantingPlan, PublicCrop } from '../api/types';
import {
  comparedGrowthDurationTypes, GROWTH_DURATION_FIELDS, growthDurationInputs, growthDurationType,
  plainGrowthDurationLabelKey, publicCropGrowthDurationTypes,
} from '../crops/growthDurations';
import { getHarvestDatesFromPlantingDate, getPlantingDateFromHarvestStart } from '../pages/planSowingDate';
import { planGrowthDuration } from '../planting-plans/planGrowingMethod';
import { missingGrowthDurationType } from '../planting-plans/plantingPlanActualDates';
import fixture from '../../../tests/fixtures/growth_duration_types.json';

const PRE_CULTIVATION = GROWTH_DURATION_FIELDS.pre_cultivation;
const DIRECT_SOWING = GROWTH_DURATION_FIELDS.direct_sowing;

type FixtureCrop = Partial<Pick<Crop, 'growth_duration_pre_cultivation_days' | 'growth_duration_direct_sowing_days'
  | 'cultivation_types' | 'cultivation_type' | 'annual_harvest_window'>>;
interface FixtureCase {
  name: string;
  general_crop?: FixtureCrop;
  crop: FixtureCrop;
  method?: { cultivation_type: CultivationType; growth_duration_days: number | null };
  plan?: Partial<PlantingPlan>;
  days?: Partial<Record<PlanCultivationType, number | null>>;
  expected: Partial<Record<PlanCultivationType | '', CultivationType | null>>;
}

const INHERITED = [PRE_CULTIVATION, DIRECT_SOWING, 'cultivation_types', 'cultivation_type'] as const;

/** The crop as the API returns it: its own values, and what it inherits beside them. */
function apiCrop({ crop, general_crop: general, method }: FixtureCase): Crop {
  const inherited = INHERITED.filter((field) => general?.[field] !== undefined
    && (crop[field] === undefined || crop[field] === '' || (crop[field] as unknown[])?.length === 0));
  return {
    id: 1, name: 'Crop', ...crop, ...(general && {
      variety: 'Variety', general_crop: 2, inherited_fields: [...inherited],
      effective_values: { ...crop, ...Object.fromEntries(inherited.map((field) => [field, general[field]])) },
    }),
    effective_growing_methods: method ? [{
      id: 7, name: 'Method', harvest_duration_days: null, propagation_duration_days: null,
      row_spacing_cm: null, distance_within_row_cm: null, timing_windows: [], inherited: false, ...method,
    }] : [],
  };
}

const cases = fixture.cases as FixtureCase[];

describe('missingGrowthDurationType (#3500)', () => {
  // The backend decides the same cases in farm/tests/test_growth_duration_types.py.
  it.each(cases.flatMap((entry) => (
    Object.entries(entry.expected).map(([type, expected]) => [entry.name, type, expected, entry] as const)
  )))('%s (%s): %s', (_name, type, expected, entry) => {
    const plan: PlantingPlan = {
      crop: 1, planting_date: '2026-05-04', cultivation_type: type as PlanCultivationType | '',
      growing_method: entry.method ? 7 : null, ...entry.plan,
    };
    expect(missingGrowthDurationType(plan, apiCrop(entry))).toBe(expected);
  });

  it('asks nothing of a plan without a crop or with an unreadable date', () => {
    const crop: Crop = { id: 1, name: 'Crop', [PRE_CULTIVATION]: 60, cultivation_types: ['pre_cultivation'] };
    const plan: PlantingPlan = { crop: 1, cultivation_type: 'direct_sowing', planting_date: '2026-05-04' };
    expect(missingGrowthDurationType(plan, undefined)).toBeNull();
    expect(missingGrowthDurationType({ ...plan, planting_date: '4.5.' }, crop)).toBeNull();
  });

  it('gives a copy that is not saved yet the note its source has no use for', () => {
    const crop: Crop = { id: 1, name: 'Crop', [PRE_CULTIVATION]: 60, cultivation_types: ['pre_cultivation'] };
    const plan: PlantingPlan = {
      crop: 1, cultivation_type: 'direct_sowing', planting_date: '2026-05-04',
      harvest_date: '2026-08-01', harvest_date_is_explicit: true,
    };
    expect(missingGrowthDurationType(plan, crop)).toBeNull();
    expect(missingGrowthDurationType({ ...plan, isNew: true } as PlantingPlan, crop)).toBe('direct_sowing');
  });
});

describe('planGrowthDuration (#3500)', () => {
  it.each(cases.flatMap((entry) => (
    Object.entries(entry.days ?? {}).map(([type, days]) => [entry.name, type, days, entry] as const)
  )))('%s (%s): %s days', (_name, type, days, entry) => {
    expect(planGrowthDuration(apiCrop(entry), entry.method ? 7 : null, type as PlanCultivationType) ?? null).toBe(days);
  });

  it('counts a direct sowing from the sowing and a planting from the planting date, both ways', () => {
    const crop: Crop = {
      id: 1, name: 'Kohlrabi', [PRE_CULTIVATION]: 52, [DIRECT_SOWING]: 66,
      cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation', 'direct_sowing'],
    };
    const harvestStarts = { direct_sowing: '2027-06-06', pre_cultivation: '2027-05-23', purchased_transplant: '2027-05-23' };
    Object.entries(harvestStarts).forEach(([type, start]) => {
      const plan = { cultivation_type: type as PlanCultivationType };
      expect(getHarvestDatesFromPlantingDate('2027-04-01', plan, crop).harvest_date).toBe(start);
      expect(getPlantingDateFromHarvestStart(start, plan, crop)).toBe('2027-04-01');
    });
    // A plan that names no type is calculated as the crop's default type.
    expect(getHarvestDatesFromPlantingDate('2027-04-01', {}, crop).harvest_date).toBe('2027-05-23');
  });
});

describe('growthDurationInputs (#3500)', () => {
  const fieldsOf = (draft: Partial<Crop>, errors = {}) => (
    growthDurationInputs(draft, errors).map(({ field, labelKey }) => [field, labelKey])
  );

  it('shows one field for one cultivation type and one per type for both', () => {
    expect(fieldsOf({ cultivation_types: ['direct_sowing'] })).toEqual([[DIRECT_SOWING, 'form.growthDurationDays']]);
    expect(fieldsOf({ cultivation_types: [], cultivation_type: '' })).toEqual([[PRE_CULTIVATION, 'form.growthDurationDays']]);
    expect(fieldsOf({ cultivation_types: ['direct_sowing', 'pre_cultivation'] })).toEqual([
      [PRE_CULTIVATION, 'form.growthDurationPreCultivationDays'],
      [DIRECT_SOWING, 'form.growthDurationDirectSowingDays'],
    ]);
  });

  it('keeps a field with an error reachable after its type was removed', () => {
    expect(fieldsOf({ cultivation_types: ['direct_sowing'] }, { [PRE_CULTIVATION]: 'invalid' })).toHaveLength(2);
  });

  it('takes the only type also where the stored default is another one', () => {
    expect(growthDurationType(['direct_sowing'], 'pre_cultivation')).toBe('direct_sowing');
  });
});

describe('growth durations of a library entry (#3500)', () => {
  const entry = (values: Partial<PublicCrop>): PublicCrop => ({
    id: 1, status: 'published', name: 'Spinach', version: 1, ...values,
  });

  it.each([
    ['its own types', { cultivation_types: ['direct_sowing'] }, { cultivation_types: ['pre_cultivation'] }, ['direct_sowing']],
    ['its single type', { cultivation_type: 'direct_sowing' }, null, ['direct_sowing']],
    ['the types of its general entry', { [PRE_CULTIVATION]: 50 }, { cultivation_types: ['pre_cultivation', 'direct_sowing'] },
      ['pre_cultivation', 'direct_sowing']],
    ['the type of its only duration', { [DIRECT_SOWING]: 66 }, {}, ['direct_sowing']],
    ['planting when nothing names a type', {}, null, ['pre_cultivation']],
  ] as [string, Partial<PublicCrop>, Partial<PublicCrop> | null, CultivationType[]][])(
    'shows the durations of %s', (_name, own, general, expected) => {
      expect(publicCropGrowthDurationTypes(entry(own), general && entry(general))).toEqual(expected);
    },
  );

  it('names the type in a comparison only where the two sides offer both', () => {
    const planted = { cultivation_types: ['pre_cultivation'] };
    expect(comparedGrowthDurationTypes(planted, { cultivation_type: 'pre_cultivation' })).toEqual(['pre_cultivation']);
    expect(comparedGrowthDurationTypes(planted, { cultivation_types: ['direct_sowing'] })).toHaveLength(2);
    expect(comparedGrowthDurationTypes({}, {})).toEqual([]);
    expect(plainGrowthDurationLabelKey(DIRECT_SOWING, ['direct_sowing'])).toBe('form.growthDurationDays');
    expect(plainGrowthDurationLabelKey(DIRECT_SOWING, ['pre_cultivation', 'direct_sowing'])).toBeNull();
    expect(plainGrowthDurationLabelKey(DIRECT_SOWING, [])).toBeNull();
    expect(plainGrowthDurationLabelKey('notes', ['direct_sowing'])).toBeNull();
  });
});
