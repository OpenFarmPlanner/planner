import { describe, expect, it } from 'vitest';
import type { Crop, CultivationType, PlanCultivationType, PlantingPlan } from '../api/types';
import { missingGrowthDurationType } from '../planting-plans/plantingPlanActualDates';
import fixture from '../../../tests/fixtures/growth_duration_types.json';

type FixtureCrop = Partial<Pick<Crop, 'growth_duration_days' | 'cultivation_types' | 'cultivation_type' | 'annual_harvest_window'>>;
interface FixtureCase {
  name: string;
  general_crop?: FixtureCrop;
  crop: FixtureCrop;
  method?: { cultivation_type: CultivationType; growth_duration_days: number | null };
  plan?: Partial<PlantingPlan>;
  expected: Partial<Record<PlanCultivationType | '', CultivationType | null>>;
}

const INHERITED = ['growth_duration_days', 'cultivation_types', 'cultivation_type'] as const;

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

describe('missingGrowthDurationType (#3500)', () => {
  // The backend decides the same cases in farm/tests/test_growth_duration_types.py.
  const cases = (fixture.cases as FixtureCase[]).flatMap((entry) => (
    Object.entries(entry.expected).map(([type, expected]) => [entry.name, type, expected, entry] as const)
  ));
  it.each(cases)('%s (%s): %s', (_name, type, expected, entry) => {
    const plan: PlantingPlan = {
      crop: 1, planting_date: '2026-05-04', cultivation_type: type as PlanCultivationType | '',
      growing_method: entry.method ? 7 : null, ...entry.plan,
    };
    const general = entry.general_crop && { id: 2, name: 'Crop', ...entry.general_crop };
    expect(missingGrowthDurationType(plan, apiCrop(entry), general)).toBe(expected);
  });

  it('asks nothing of a plan without a crop or with an unreadable date', () => {
    const crop: Crop = { id: 1, name: 'Crop', growth_duration_days: 60, cultivation_types: ['pre_cultivation'] };
    const plan: PlantingPlan = { crop: 1, cultivation_type: 'direct_sowing', planting_date: '2026-05-04' };
    expect(missingGrowthDurationType(plan, undefined, undefined)).toBeNull();
    expect(missingGrowthDurationType({ ...plan, planting_date: '4.5.' }, crop, undefined)).toBeNull();
  });

  it('gives a copy that is not saved yet the note its source has no use for', () => {
    const crop: Crop = { id: 1, name: 'Crop', growth_duration_days: 60, cultivation_types: ['pre_cultivation'] };
    const plan: PlantingPlan = {
      crop: 1, cultivation_type: 'direct_sowing', planting_date: '2026-05-04',
      harvest_date: '2026-08-01', harvest_date_is_explicit: true,
    };
    expect(missingGrowthDurationType(plan, crop, undefined)).toBeNull();
    expect(missingGrowthDurationType({ ...plan, isNew: true } as PlantingPlan, crop, undefined)).toBe('direct_sowing');
  });
});
