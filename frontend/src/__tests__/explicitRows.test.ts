import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/explicit_rows.json';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';
import {
  compatibleRowSettings, explicitRowFields, hasExplicitRows, inferRowDirection, inRowSpacingForPlantCount,
  plantsInFullestRow, plantsInRows, roundAreaSqm, rowLengthForPlantCount, rowsAreaSqm,
  suggestNumericRows, suggestRowsForPlantCount, toPositiveNumber, US_IN_ROW_SPACING_STEP_M,
} from '../planting-plans/explicitRows';

describe('explicit rows (shared fixture)', () => {
  it.each(cases.plantsInRows)('counts $row_count × $row_length_m m at $in_row_spacing_m m like the backend', (item) => {
    expect(plantsInRows(item.row_count, Number(item.row_length_m), Number(item.in_row_spacing_m))).toBe(item.plants);
    expect(item.row_count * Number(item.row_length_m)).toBeCloseTo(Number(item.row_metres), 9);
  });

  it.each(cases.rowsArea)('calculates $area_sqm m² for $row_count × $row_length_m m on $bed_length_m × $bed_width_m m like the backend (#3177)', (item) => {
    expect(rowsAreaSqm(item.row_count, Number(item.row_length_m), Number(item.row_spacing_m), {
      bedLengthM: Number(item.bed_length_m), bedWidthM: Number(item.bed_width_m), bedAreaSqm: Number(item.bed_area_sqm),
    })).toBe(Number(item.area_sqm));
  });

  it.each(cases.inferRowDirection)('infers $direction for $row_count × $row_length_m m on $bed_length_m × $bed_width_m m like the backend (#3546)', (item) => {
    expect(inferRowDirection(
      item.row_count, Number(item.row_length_m), Number(item.row_spacing_m),
      Number(item.bed_length_m), Number(item.bed_width_m),
    )).toBe(item.direction);
  });

  it.each(cases.rowLengthForPlantCount)('computes row length for $plant_count plants in $row_count rows at $in_row_spacing_m m like the backend (#3407)', (item) => {
    expect(plantsInFullestRow(item.plant_count, item.row_count)).toBe(item.plants_in_fullest_row);
    const length = rowLengthForPlantCount(item.plant_count, item.row_count, Number(item.in_row_spacing_m));
    expect(length).toBeCloseTo(Number(item.row_length_m), 6);
    expect(plantsInRows(item.row_count, length!, Number(item.in_row_spacing_m))).toBeGreaterThanOrEqual(item.plant_count);
  });

  it.each(cases.inRowSpacingForPlantCount)('computes in-row spacing for $plant_count plants in $row_count × $row_length_m m (step $step_m) like the backend (#3407)', (item) => {
    expect(plantsInFullestRow(item.plant_count, item.row_count)).toBe(item.plants_in_fullest_row);
    const spacing = inRowSpacingForPlantCount(
      item.plant_count, item.row_count, Number(item.row_length_m), Number(item.step_m),
    );
    if (item.in_row_spacing_m === null) {
      expect(spacing).toBeNull();
    } else {
      expect(spacing).toBeCloseTo(Number(item.in_row_spacing_m), 6);
      expect(plantsInRows(item.row_count, Number(item.row_length_m), spacing!)).toBeGreaterThanOrEqual(item.plant_count);
    }
  });

  it('reads the plan representation from the server, never from the view', () => {
    expect(hasExplicitRows({ plant_count_method: 'rows' })).toBe(true);
    expect(hasExplicitRows({ plant_count_method: 'area' })).toBe(false);
    expect(hasExplicitRows({})).toBe(false);
  });

  it('accepts only positive finite numbers', () => {
    expect(toPositiveNumber('0.300')).toBe(0.3);
    expect(toPositiveNumber(0)).toBeNull();
    expect(toPositiveNumber('')).toBeNull();
    expect(toPositiveNumber(null)).toBeNull();
  });

  it('copies row_plant_count and row_area_is_explicit with explicitRowFields (#3407, #3355)', () => {
    expect(explicitRowFields({
      plant_count_method: 'rows', row_count: 3, row_length_m: '25.05',
      row_spacing_m: null, in_row_spacing_m: '0.15', row_plant_count: 500,
      row_area_is_explicit: true,
    })).toEqual({
      row_count: 3, row_length_m: '25.05', row_spacing_m: null,
      in_row_spacing_m: '0.15', row_plant_count: 500, row_area_is_explicit: true,
    });
    expect(explicitRowFields({
      plant_count_method: 'rows', row_count: 2, row_length_m: '20',
      row_spacing_m: '0.30', in_row_spacing_m: null, row_plant_count: null,
    })).toEqual({
      row_count: 2, row_length_m: '20', row_spacing_m: '0.30',
      in_row_spacing_m: null, row_plant_count: null, row_area_is_explicit: false,
    });
  });
});

describe('reusing explicit row settings', () => {
  const target = { length: 25, width: 0.75, area: 18.75, direction: 'along_length' as const,
    cropRowSpacing: 0.3, cropPlantSpacing: 0.08 };
  const source = { id: 8, planting_date: '2026-03-04', direction: null, row_count: 2,
    row_length_m: '24.96', row_spacing_m: null, in_row_spacing_m: null };

  it('resolves inherited spacing and keeps explicit source overrides editable', () => {
    expect(compatibleRowSettings(source, target)).toMatchObject({ spacing: 0.08, pitch: 0.3,
      count: 2, direction: 'along_length', ownRowSpacing: null });
    expect(compatibleRowSettings({ ...source, row_spacing_m: '0.25', in_row_spacing_m: '0.1' }, target))
      .toMatchObject({ ownRowSpacing: 0.25, ownPlantSpacing: 0.1 });
  });

  it('rejects rows beyond the footprint, area, direction, or available plant spacing', () => {
    expect(compatibleRowSettings({ ...source, row_count: 3 }, target)).toBeNull();
    expect(compatibleRowSettings({ ...source, row_length_m: '26' }, target)).toBeNull();
    expect(compatibleRowSettings({ ...source, direction: 'across_width' }, target)).toBeNull();
    expect(compatibleRowSettings(source, { ...target, area: 7 })).toBeNull();
    expect(compatibleRowSettings(source, { ...target, cropPlantSpacing: null })).toBeNull();
  });
});

describe('suggesting rows for an allocation', () => {
  const bed = (direction: 'along_length' | 'across_width', area: number | null, spacing: number | null,
    length: number | null = 30, width: number | null = 0.9) => suggestNumericRows(length, width, direction, area, spacing);

  it('uses the bed metres of a partial allocation as row length along the bed', () => {
    expect(bed('along_length', 1.8, 0.15)).toEqual({ length: 2, count: 6 });
    expect(bed('along_length', 1.8, 0.02)).toEqual({ length: 2, count: 45 });
  });

  it('keeps the bed width as row length across the bed and fills the bed metres', () => {
    expect(bed('across_width', 1.8, 0.15)).toEqual({ length: 0.9, count: 13 });
  });

  it('keeps the whole bed for a full allocation, even an oversized one', () => {
    expect(bed('along_length', 27, 0.15)).toEqual({ length: 30, count: 6 });
    expect(bed('along_length', 40, 0.15)).toEqual({ length: 30, count: 6 });
    expect(bed('across_width', 27, 0.15)).toEqual({ length: 0.9, count: 200 });
  });

  it('falls back to the measured side without a count when width, area or spacing is unknown', () => {
    expect(bed('along_length', 1.8, 0.15, 30, null)).toEqual({ length: 30, count: null });
    expect(bed('along_length', null, 0.15)).toEqual({ length: 30, count: null });
    expect(bed('along_length', 1.8, null)).toEqual({ length: 2, count: null });
    expect(bed('across_width', 1.8, 0.15, 30, null)).toEqual({ length: null, count: null });
  });
});

describe('suggesting rows for an entered plant count (#3407)', () => {
  it('suggests the smallest row count fitting on the bed and allows outer rows closer than half spacing', () => {
    // 0.75 m × 30 m bed, 30 cm row spacing, 15 cm in-row spacing, 500 plants -> 3 rows of 25.05 m.
    expect(suggestRowsForPlantCount(30, 0.75, 'along_length', 500, 0.30, 0.15)).toEqual({
      count: 3, length: 25.05,
    });
    // 100 plants fit in 1 row of 15 m.
    expect(suggestRowsForPlantCount(30, 0.75, 'along_length', 100, 0.30, 0.15)).toEqual({
      count: 1, length: 15,
    });
    // Across the width: 5 plants per 0.75 m row -> 100 rows of 0.75 m.
    expect(suggestRowsForPlantCount(30, 0.75, 'across_width', 500, 0.30, 0.15)).toEqual({
      count: 100, length: 0.75,
    });
  });

  it('caps row count to bed width so too-many-plants leaves the row length longer than the bed', () => {
    expect(suggestRowsForPlantCount(30, 0.75, 'along_length', 700, 0.30, 0.15)).toEqual({
      count: 3, length: 35.1,
    });
  });

  it('supports US units and beds without dimensions or row spacing', () => {
    expect(suggestRowsForPlantCount(30.48, 0.762, 'along_length', 500, 0.3048, 0.1524)).toEqual({
      count: 3, length: 25.4508,
    });
    expect(inRowSpacingForPlantCount(500, 3, 30.48, US_IN_ROW_SPACING_STEP_M)).toBe(0.182372);
    expect(suggestRowsForPlantCount(30, null, 'along_length', 500, null, 0.15)).toEqual({
      count: 3, length: 25.05,
    });
    expect(suggestRowsForPlantCount(null, null, 'along_length', 500, 0.30, 0.15)).toEqual({
      count: null, length: null,
    });
  });

  it('preserves row_plant_count via plant_limit and tight across margin in proposeCropLayout', () => {
    const layout = proposeCropLayout({
      row_count: 3, row_length_m: '25.05', row_plant_count: 500, plants_count: 500,
      layout_spacing: { in_row_m: 0.15, row_m: 0.30 },
    }, { widthM: 0.75, lengthM: 30 });
    expect(layout).toMatchObject({
      kind: 'rows', direction: 'along_length', width_m: 0.75, length_m: 25.05,
      margin_width_m: 0.075, plant_limit: 500,
    });
  });
});

describe('occupied area from explicit rows (#3177)', () => {
  it('calculates rows × length × row spacing rounded to 0.01 m²', () => {
    expect(rowsAreaSqm(2, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(12);
    expect(rowsAreaSqm(2, 2.015, 0.2)).toBe(0.81);
    expect(rowsAreaSqm(3, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(18);
    expect(roundAreaSqm('12.345')).toBe(12.35);
    expect(roundAreaSqm(0)).toBeNull();
  });

  it('treats the across side as full when the leftover strip is narrower than one row spacing', () => {
    // 7 × 0.25 = 1.75 m in a 1.88 m wide bed leaves 0.13 m < 0.25 m -> full width.
    expect(rowsAreaSqm(7, 10, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(18.8);
    expect(rowsAreaSqm(7, 8.51, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(16);
    // 6 × 0.25 = 1.50 m leaves 0.38 m >= 0.25 m -> not full width.
    expect(rowsAreaSqm(6, 10, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(15);
    // Across the width: 33 × 0.3 = 9.9 m in a 10 m long bed leaves 0.1 m < 0.3 m -> full length.
    expect(rowsAreaSqm(33, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2, direction: 'across_width' })).toBe(12);
    expect(rowsAreaSqm(33, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2 })).toBe(12);
    // 13 × 0.15 = 1.95 m across a 30 m bed is a partial bed, not full length.
    expect(rowsAreaSqm(13, 0.9, 0.15, { bedLengthM: 30, bedWidthM: 0.9, direction: 'across_width' })).toBe(1.76);
  });

  it('infers across_width for short saved rows matching the bed width', () => {
    // 7 × 0.25 = 1.75 m along a 10 m bed leaves 8.25 m, not a full 1.88 m side.
    expect(rowsAreaSqm(7, 1.88, 0.25, { bedLengthM: 10, bedWidthM: 1.88 })).toBe(3.29);
    expect(rowsAreaSqm(4, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2 })).toBe(1.44);
  });

  it('keeps rows measured in inches and feet exact (#3231)', () => {
    // 3 rows of 100 ft at 10 in fill a bed of 100 x 2.5 ft.
    const bedSides = { bedLengthM: 30.48, bedWidthM: 0.762, bedAreaSqm: 23.22576 };
    expect(rowsAreaSqm(3, 30.48, 0.254, bedSides)).toBe(23.22576);
    expect(rowsAreaSqm(2, 6.096, 0.254)).toBe(3.096768);
    expect(roundAreaSqm(23.22576)).toBe(23.22576);
    expect(suggestNumericRows(30.48, 0.762, 'along_length', 4.645152, 0.254)).toEqual({ length: 6.096, count: 3 });
  });

  it('never exceeds the measured bed area and returns null without positive inputs', () => {
    expect(rowsAreaSqm(5, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(24);
    expect(rowsAreaSqm(4, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2, bedAreaSqm: 22.5 })).toBe(22.5);
    expect(rowsAreaSqm(4, 20, 0.3, { bedAreaSqm: 1.875 })).toBe(1.875);
    expect(rowsAreaSqm(2, 20, null)).toBeNull();
    expect(rowsAreaSqm(null, 20, 0.3)).toBeNull();
    expect(rowsAreaSqm(2, null, 0.3)).toBeNull();
  });
});
