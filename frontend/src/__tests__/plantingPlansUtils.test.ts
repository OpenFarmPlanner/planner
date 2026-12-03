import type { Crop } from '../api/types';
import { describe, expect, it } from 'vitest';
import {
  areRowsSemanticallyEqual,
  getAllowedCultivationTypesForCrop,
  getSeasonOccupancyStatus,
  individualCropDefaults,
  isEmptyNewPlantingPlanRow,
  type PlantingPlanRow,
} from '../pages/plantingPlansUtils';

describe('the season status of a dated planting', () => {
  const season = { minDate: '2026-09-01', maxDate: '2027-08-31' };

  it.each([
    ['2026-09-01', '2027-08-31', 'only'],
    ['2026-10-01', '2029-01-01', 'starts'],
    ['2025-10-01', '2029-01-01', 'continues'],
    ['2025-10-01', '2026-09-01', 'ends'],
    ['2025-10-01', '2026-08-31', null],
  ])('classifies the interval %s through %s', (start, end, status) => {
    expect(getSeasonOccupancyStatus(start, end, season)).toBe(status);
  });
});

describe('individual canopy suggestions', () => {
  const apple = { id: 1, name: 'Apple', crop_species: 1, row_spacing_cm: 450, distance_within_row_cm: 400,
    estimated_canopy_diameter_m: 3.8 } as Crop;
  const topaz = { ...apple, id: 2, variety: 'Topaz', estimated_canopy_diameter_m: null };
  it('prefers the explicit variety value and otherwise uses its general crop', () => {
    expect(individualCropDefaults(2, [apple, topaz]).canopy).toBe(3.8);
    expect(individualCropDefaults(2, [apple, { ...topaz, estimated_canopy_diameter_m: 3 }]).canopy).toBe(3);
  });
  it('leaves a crop without a canopy estimate empty even when both spacings are supplied', () => {
    expect(individualCropDefaults(2, [topaz]).canopy).toBeUndefined();
  });
});

describe('getAllowedCultivationTypesForCrop', () => {
  it('returns only allowed values from cultivation_types', () => {
    const options = getAllowedCultivationTypesForCrop({
      cultivation_types: ['direct_sowing'],
    } as never);

    expect(options).toEqual(['direct_sowing']);
  });

  it('falls back to cultivation_type if cultivation_types is missing', () => {
    const options = getAllowedCultivationTypesForCrop({
      cultivation_type: 'pre_cultivation',
    } as never);

    expect(options).toEqual(['pre_cultivation', 'purchased_transplant']);
  });

  it('uses live inherited cultivation restrictions for a variety', () => {
    const options = getAllowedCultivationTypesForCrop({
      cultivation_types: [],
      cultivation_type: '',
      effective_values: {
        cultivation_types: ['pre_cultivation'],
        cultivation_type: 'pre_cultivation',
      },
    } as never);

    expect(options).toEqual(['pre_cultivation', 'purchased_transplant']);
  });

  it('falls back to every option when crop does not define restrictions', () => {
    const options = getAllowedCultivationTypesForCrop(undefined);

    expect(options).toEqual(['direct_sowing', 'pre_cultivation', 'purchased_transplant']);
  });

  it('allows bought-in plants exactly when transplanting is allowed', () => {
    expect(getAllowedCultivationTypesForCrop({
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
    } as never)).toEqual(['direct_sowing', 'pre_cultivation', 'purchased_transplant']);
    expect(getAllowedCultivationTypesForCrop({
      cultivation_types: ['direct_sowing'],
    } as never)).not.toContain('purchased_transplant');
  });
});

describe('isEmptyNewPlantingPlanRow', () => {
  const emptyRow: PlantingPlanRow = {
    id: -1,
    isNew: true,
    crop: 0,
    bed: 0,
    location_id: undefined,
    field_id: undefined,
    cultivation_type: '',
    planting_date: '',
    quantity: undefined,
    area_m2: undefined,
    plants_count: undefined,
    notes: '',
    note_attachment_count: 0,
  } as PlantingPlanRow;

  it('treats a default new planting plan row as empty', () => {
    expect(isEmptyNewPlantingPlanRow(emptyRow)).toBe(true);
  });

  it('treats selected crop or bed values as user input', () => {
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, crop: 12 })).toBe(false);
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, bed: 34 })).toBe(false);
  });

  it('treats entered free-form values as user input', () => {
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, cultivation_type: 'direct_sowing' })).toBe(false);
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, planting_date: new Date('2026-04-01') as never })).toBe(false);
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, notes: 'Needs shade' })).toBe(false);
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, area_m2: 2.5 })).toBe(false);
    expect(isEmptyNewPlantingPlanRow({ ...emptyRow, area_m2: 'max' as never })).toBe(false);
  });
});

describe('areRowsSemanticallyEqual', () => {
  const row: PlantingPlanRow = {
    id: 1,
    crop: 2,
    bed: 3,
    planting_date: '2026-04-01',
    rotation_status: 'conflict',
    rotation_findings: [],
  };

  it('treats a changed rotation status as a change, so filters and counts refresh', () => {
    expect(areRowsSemanticallyEqual([row], [{ ...row }])).toBe(true);
    expect(areRowsSemanticallyEqual([row], [{ ...row, rotation_status: 'accepted' }])).toBe(false);
    expect(areRowsSemanticallyEqual([row], [{ ...row, rotation_findings: [{ kind: 'no_family' }] as never }])).toBe(false);
  });

  it('compares rotation findings by value, not by array identity', () => {
    const withFindings = { ...row, rotation_findings: [{ kind: 'ok', year: 2025 }] as never };
    const reloaded = { ...row, rotation_findings: [{ kind: 'ok', year: 2025 }] as never };
    expect(areRowsSemanticallyEqual([withFindings], [reloaded])).toBe(true);
  });
});
