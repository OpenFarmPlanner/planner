import { describe, expect, it } from 'vitest';
import type { PlantLayout } from '../api/types';
import { getPlantingPattern } from '../planting-plans/plantingPattern';

const area: PlantLayout = { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 3 };

describe('displayed planting patterns', () => {
  it('distinguishes an allocation, a footprint, and recorded rows', () => {
    expect(getPlantingPattern({ area_usage_sqm: '3.00' })).toBe('allocation');
    expect(getPlantingPattern({ placement_mode: 'area', parcel: 1, layout: area })).toBe('rectangle');
    expect(getPlantingPattern({ layout: { ...area, kind: 'rows' } })).toBe('rows');
    expect(getPlantingPattern({ plant_count_method: 'rows', area_usage_sqm: '3.00' })).toBe('rows');
  });

  it.each(['individual_bed', 'individual_parcel', 'individual_site'] as const)(
    'classifies %s without requiring positions',
    placement_mode => expect(getPlantingPattern({ placement_mode })).toBe('individual'),
  );

  it('leaves drafts and unplaced direct areas without a pattern', () => {
    expect(getPlantingPattern({})).toBeNull();
    expect(getPlantingPattern({ area_usage_sqm: '0.00' })).toBeNull();
    expect(getPlantingPattern({ placement_mode: 'area', site: 1, area_usage_sqm: 2 })).toBeNull();
  });
});
