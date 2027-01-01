import { describe, expect, it } from 'vitest';
import type { Bed, Crop, Field, PlantingPlan } from '../api/types';
import {
  collectOccupiedPlantPositions, defaultEdgeMargins, generateRegularPlants, getIndividualPlantFrames, individualCanopyDefault, individualCropSpacings,
  individualPlacementPeriod, intersectsPlantingPeriod, plantingPeriodsMayOverlap, type RegularPlantInputs,
} from '../pages/individualPlantGeneration';

const wholeBed = { width: 2, height: 4 };
const wideBedInputs: RegularPlantInputs = {
  count: 'max', plantSpacing: 0.5, rowSpacing: 1.5, marginWidth: 0.5, marginLength: 0.5, along: 'width',
};

describe('regular individual plant positions', () => {
  it('counts overlapping exclusions once and generates only points assigned to the selected area', () => {
    const dimensions = { width: 5, height: 5 };
    const preview = generateRegularPlants(dimensions, {
      count: 'max', plantSpacing: 1, rowSpacing: 1, marginWidth: 0, marginLength: 0, along: 'length',
    }, [{ x_m: 0, y_m: 0 }], 0, {
      bounds: { x: 0, y: 0, ...dimensions },
      excluded: [{ x: 1, y: 1, width: 2, height: 2 }, { x: 3, y: 0, width: 1, height: 4 }],
    });
    expect(preview).toMatchObject({ freeSlots: 19n, maxAdditional: 19 });
    expect(preview.positions).toHaveLength(19);
    expect(preview.positions).toContainEqual({ x_m: 3, y_m: 5 });
    expect(preview.positions).not.toContainEqual({ x_m: 3, y_m: 3 });
    expect(preview.positions).not.toContainEqual({ x_m: 0, y_m: 0 });
  });
  it('fills a rectangular bed without leaving its measured bounds or margins', () => {
    const result = generateRegularPlants(wholeBed, wideBedInputs, [], 0);
    expect(result).toMatchObject({ rowCount: 3, maxAdditional: 9, freeSlots: 9n });
    expect(result.positions).toEqual([
      { x_m: 0.5, y_m: 0.5 }, { x_m: 1, y_m: 0.5 }, { x_m: 1.5, y_m: 0.5 },
      { x_m: 0.5, y_m: 2 }, { x_m: 1, y_m: 2 }, { x_m: 1.5, y_m: 2 },
      { x_m: 0.5, y_m: 3.5 }, { x_m: 1, y_m: 3.5 }, { x_m: 1.5, y_m: 3.5 },
    ]);
  });

  it('turns the row orientation and stops at the exact requested number', () => {
    const inputs = { ...wideBedInputs, along: 'length' as const, count: 4 };
    const result = generateRegularPlants(wholeBed, inputs, [], 0);
    expect(result).toMatchObject({ rowCount: 1, maxAdditional: 7, freeSlots: 7n });
    expect(result.positions).toEqual([
      { x_m: 0.5, y_m: 0.5 }, { x_m: 0.5, y_m: 1 },
      { x_m: 0.5, y_m: 1.5 }, { x_m: 0.5, y_m: 2 },
    ]);
  });

  it('skips duplicates and meaningful spacing conflicts and keeps positions at the exact spacing', () => {
    const occupied = [{ x_m: 0.5, y_m: 0.5 }, { x_m: 1.5, y_m: 2.2 }];
    const result = generateRegularPlants(wholeBed, wideBedInputs, occupied, 2);
    expect(result).toMatchObject({ maxAdditional: 6, blockedSlots: 3 });
    expect(result.positions).toContainEqual({ x_m: 1, y_m: 0.5 });
    expect(result.positions).not.toContainEqual({ x_m: 1.5, y_m: 2 });
    expect(occupied).toEqual([{ x_m: 0.5, y_m: 0.5 }, { x_m: 1.5, y_m: 2.2 }]);
  });

  it.each([
    [{ count: 10 }, 'notEnough'],
    [{ count: 1.5 }, 'count'],
    [{ rowSpacing: 0 }, 'spacing'],
    [{ plantSpacing: null }, 'spacing'],
    [{ marginWidth: -0.01 }, 'margin'],
    [{ marginWidth: 1.1 }, 'noFit'],
  ] as const)('rejects unusable input %o before emitting positions', (change, problem) => {
    const result = generateRegularPlants(wholeBed, { ...wideBedInputs, ...change }, [], 0);
    expect(result).toMatchObject({ positions: [], problem });
  });

  it('reports missing measurements and leaves positions empty', () => {
    const result = generateRegularPlants(null, wideBedInputs, [], 0);
    expect(result).toMatchObject({ positions: [], problem: 'dimensions' });
  });

  it('does not materialize a huge grid or truncate a request at the per-plan cap', () => {
    const parcel = { width: 900_000, height: 900_000 };
    const inputs = { ...wideBedInputs, plantSpacing: 0.01, rowSpacing: 0.01 };
    const result = generateRegularPlants(parcel, inputs, [], 750);
    expect(result).toMatchObject({
      problem: 'cap', maxAdditional: 250, positions: [],
    });
    expect(result.freeSlots).toBeGreaterThan(1_000_000_000n);
    expect(generateRegularPlants(parcel, { ...inputs, count: 251 }, [], 750).positions).toHaveLength(0);
    expect(generateRegularPlants(parcel, { ...inputs, count: 250 }, [], 750).positions).toHaveLength(250);
  });

  it('keeps centimetre positions within fractional measured boundaries', () => {
    const input = { ...wideBedInputs, marginWidth: 0, marginLength: 0, plantSpacing: 0.01, rowSpacing: 1 };
    const { positions } = generateRegularPlants({ width: 0.045, height: 0.5 }, input, [], 0);
    expect(positions.at(-1)).toEqual({ x_m: 0.04, y_m: 0 });
  });
});

describe('shared placement geometry and occupancy', () => {
  const plot = { id: 10, location: 1, name: 'North', width_m: 12, length_m: 16 } as Field;
  const bed = { id: 11, name: 'Mixed bed', field: 10, width_m: 2, length_m: 4 } as Bed;
  const period = { start: '2026-05-20', end: '2026-06-30' };

  it('projects bed stems into parcel space, preserving area plans and excluding past placements', () => {
    const frames = getIndividualPlantFrames([plot], [bed], {}).get(10)!;
    const frame = frames.get('bed:11')!;
    const bedStem = { id: 'first', x_m: 0.5, y_m: 1 };
    const plotStem = {
      id: 'second',
      x_m: frame.rect.x + 1.5 / frame.dimensions.width * frame.rect.width,
      y_m: frame.rect.y + 3 / frame.dimensions.height * frame.rect.height,
    };
    const plans: PlantingPlan[] = [
      { id: 1, crop: 5, bed: 11, placement_mode: 'individual_bed', planting_date: '2026-05-20',
        occupancy_end_date: '2026-06-01', individual_positions: [bedStem] },
      { id: 2, crop: 6, bed: null, parcel: 10, planting_date: '2026-05-10',
        occupancy_end_date: '2026-05-20', individual_positions: [plotStem] },
      { id: 3, crop: 7, bed: 11, area_usage_sqm: 3, planting_date: '2026-05-20' },
      { id: 4, crop: 8, bed: null, parcel: 10, planting_date: '2026-05-10',
        occupancy_end_date: '2026-05-19', individual_positions: [plotStem] },
    ];
    const bedOccupied = collectOccupiedPlantPositions({ frames, parent: { kind: 'bed', id: 11 }, plans, period });
    expect(bedOccupied).toHaveLength(2);
    expect(bedOccupied[0]).toEqual(bedStem);
    expect(bedOccupied[1].x_m).toBeCloseTo(1.5);
    expect(bedOccupied[1].y_m).toBeCloseTo(3);

    const plotOccupied = collectOccupiedPlantPositions({
      frames, parent: { kind: 'field', id: 10 }, plans, period, planId: 2,
    });
    expect(plotOccupied).toHaveLength(1);
    expect(plotOccupied[0].x_m).toBeCloseTo(frame.rect.x + frame.rect.width / 4);
    expect(plotOccupied[0].y_m).toBeCloseTo(frame.rect.y + frame.rect.height / 4);
    expect(generateRegularPlants(wholeBed, wideBedInputs, bedOccupied, 0).blockedSlots).toBeGreaterThan(0);
  });

  it('uses the last day of February when perennial standing time starts on a leap day', () => {
    const crop = { name: 'Apple', planning_type: 'perennial', standing_time_years: 1 } as Crop;
    expect(individualPlacementPeriod('2028-02-29', crop)).toEqual({
      start: '2028-02-29', end: '2029-02-28',
    });
  });

  it('uses the original dates of continuing perennials and inclusive occupation endpoints', () => {
    const apple = { crop: 1, planting_date: '2024-04-12', clearing_date: '2034-04-12',
      occupancy_end_date: '2034-04-12' } as PlantingPlan;
    const perennial = individualPlacementPeriod('2034-01-01', undefined, apple)!;
    expect(perennial.start).toBe('2024-04-12');
    expect(intersectsPlantingPeriod(perennial, { start: '2034-04-12', end: '2034-08-20' })).toBe(true);
    expect(intersectsPlantingPeriod(perennial, { start: '2034-04-13', end: '2034-08-20' })).toBe(false);
    expect(intersectsPlantingPeriod(perennial, { start: '2024-01-01', end: '2024-04-11' })).toBe(false);
  });

  it('only excludes a possible neighbor when both placement periods are known and disjoint', () => {
    const winter = { start: '2026-01-15', end: '2026-02-01' };
    expect(plantingPeriodsMayOverlap(period, winter)).toBe(false);
    expect(plantingPeriodsMayOverlap(null, winter)).toBe(true);
    expect(plantingPeriodsMayOverlap(period, null)).toBe(true);
    expect(plantingPeriodsMayOverlap(null, null)).toBe(true);
  });

  it('uses effective crop values for different in-row and between-row spacing', () => {
    const crop = {
      name: 'Bean', distance_within_row_cm: 25,
      effective_values: { row_spacing_cm: 80, growth_duration_pre_cultivation_days: 30, harvest_duration_days: 10 },
    } as Crop;
    expect(individualCropSpacings(crop)).toEqual({ plantSpacing: 0.25, rowSpacing: 0.8 });
    expect(individualCropSpacings(undefined)).toEqual({ plantSpacing: null, rowSpacing: null });
    expect(individualPlacementPeriod('2026-05-20', crop)).toEqual({
      start: '2026-05-20', end: '2026-06-29',
    });
  });

  it('takes durations and spacing from the plan\'s growing method before the crop\'s (#2912)', () => {
    const method = {
      id: 9, name: 'Busch', cultivation_type: 'direct_sowing' as const, growth_duration_days: 60,
      harvest_duration_days: null, propagation_duration_days: null, row_spacing_cm: 50,
      distance_within_row_cm: null, timing_windows: [], inherited: true,
    };
    const crop = {
      name: 'Bean', distance_within_row_cm: 25,
      effective_values: { row_spacing_cm: 80, growth_duration_pre_cultivation_days: 30, harvest_duration_days: 10 },
      effective_growing_methods: [method],
    } as Crop;
    // 60 days of the method plus the crop's 10 days of harvest.
    expect(individualPlacementPeriod('2026-05-20', crop, undefined, 9)).toEqual({
      start: '2026-05-20', end: '2026-07-29',
    });
    expect(individualCropSpacings(crop, '9')).toEqual({ plantSpacing: 0.25, rowSpacing: 0.5 });
    // No method, or one the crop does not offer, keeps the crop's values.
    expect(individualPlacementPeriod('2026-05-20', crop, undefined, 77)?.end).toBe('2026-06-29');
    expect(individualCropSpacings(crop, null)).toEqual({ plantSpacing: 0.25, rowSpacing: 0.8 });
  });
});

describe('plant diameter default for new individual plants (#2116)', () => {
  const crop = (values: Partial<Crop>) => ({ name: 'Kultur', ...values }) as Crop;

  it('prefers an explicit diameter, also the general crop\'s, over the within-row spacing', () => {
    const apple = crop({ id: 1, crop_species: 7, estimated_canopy_diameter_m: '3.80', distance_within_row_cm: 400 });
    const topaz = crop({ id: 2, crop_species: 7, variety: 'Topaz', distance_within_row_cm: 350 });
    expect(individualCanopyDefault(1, [apple, topaz])).toBe(3.8);
    expect(individualCanopyDefault(2, [apple, topaz])).toBe(3.8);
  });

  it('estimates from the effective within-row spacing in metres, also when inherited', () => {
    const lettuce = crop({ id: 3, distance_within_row_cm: 30, row_spacing_cm: 25 });
    const variety = crop({
      id: 4, crop_species: 9, variety: 'Maikönig', effective_values: { distance_within_row_cm: 27.5 },
    } as Partial<Crop>);
    expect(individualCanopyDefault(3, [lettuce])).toBe(0.3);
    expect(individualCanopyDefault(4, [variety])).toBe(0.28);
  });

  it('never uses the row spacing and leaves the value empty without a basis', () => {
    expect(individualCanopyDefault(5, [crop({ id: 5, row_spacing_cm: 40 })])).toBeNull();
    expect(individualCanopyDefault(6, [crop({ id: 6, distance_within_row_cm: 0, estimated_canopy_diameter_m: 0 })])).toBeNull();
    expect(individualCanopyDefault(99, [])).toBeNull();
  });
});

describe('edge clearance of regular fills (#2140)', () => {
  it('uses half the spacing of each axis, or the canopy radius when larger, rounded up to centimetres', () => {
    expect(defaultEdgeMargins({ plantSpacing: 0.5, rowSpacing: 1.5 }, 'length', null))
      .toEqual({ marginWidth: 0.75, marginLength: 0.25 });
    expect(defaultEdgeMargins({ plantSpacing: 0.5, rowSpacing: 1.5 }, 'width', null))
      .toEqual({ marginWidth: 0.25, marginLength: 0.75 });
    expect(defaultEdgeMargins({ plantSpacing: 4, rowSpacing: 4.5 }, 'length', 5))
      .toEqual({ marginWidth: 2.5, marginLength: 2.5 });
    expect(defaultEdgeMargins({ plantSpacing: 0.33, rowSpacing: null }, 'length', Number.NaN))
      .toEqual({ marginWidth: 0, marginLength: 0.17 });
  });

  it('centres one row where the full clearance does not fit but the canopy does', () => {
    const currant = { plantSpacing: 1.5, rowSpacing: 2 };
    const narrowBed = { width: 1.2, height: 6 };
    const margins = defaultEdgeMargins(currant, 'length', 1.2, narrowBed);
    expect(margins).toEqual({ marginWidth: 0.6, marginLength: 0.75 });
    const preview = generateRegularPlants(narrowBed, { count: 'max', along: 'length', ...currant, ...margins }, [], 0,
      { bounds: { x: 0, y: 0, ...narrowBed }, excluded: [] });
    expect(preview.positions).toEqual([{ x_m: 0.6, y_m: 0.75 }, { x_m: 0.6, y_m: 2.25 }, { x_m: 0.6, y_m: 3.75 }, { x_m: 0.6, y_m: 5.25 }]);
    // Too narrow even for the canopy: the clearance stays and nothing fits.
    expect(defaultEdgeMargins(currant, 'length', 1.2, { width: 1, height: 6 }).marginWidth).toBe(1);
  });

  it('keeps every canopy inside the target and clear of the areas a fill leaves out', () => {
    const dimensions = { width: 6, height: 8 };
    const spacing = { plantSpacing: 0.5, rowSpacing: 0.5 };
    const canopy = 0.5;
    const margins = defaultEdgeMargins(spacing, 'length', canopy);
    const bed = { x: 0.6, y: 1.5, width: 1.2, height: 6 };
    const preview = generateRegularPlants(dimensions, { count: 'max', along: 'length', ...spacing, ...margins }, [], 0,
      { bounds: { x: 0, y: 0, ...dimensions }, excluded: [bed] }, 10_000);
    const radius = canopy / 2;
    expect(preview.positions.length).toBeGreaterThan(0);
    for (const { x_m, y_m } of preview.positions) {
      expect(x_m - radius).toBeGreaterThanOrEqual(0);
      expect(y_m - radius).toBeGreaterThanOrEqual(0);
      expect(x_m + radius).toBeLessThanOrEqual(dimensions.width);
      expect(y_m + radius).toBeLessThanOrEqual(dimensions.height);
      const gapX = Math.max(bed.x - x_m, x_m - (bed.x + bed.width), 0);
      const gapY = Math.max(bed.y - y_m, y_m - (bed.y + bed.height), 0);
      expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(radius - 1e-9);
    }
    // Exactly the clearance away from the bed is allowed.
    expect(preview.positions).toContainEqual({ x_m: 2.25, y_m: 2.25 });
  });

  it('places plants on the edge again with explicit zero margins and leaves a too narrow target empty', () => {
    const dimensions = { width: 2, height: 2 };
    const inputs = { count: 'max' as const, along: 'length' as const, plantSpacing: 1, rowSpacing: 1 };
    const geometry = { bounds: { x: 0, y: 0, ...dimensions }, excluded: [] };
    expect(generateRegularPlants(dimensions, { ...inputs, marginWidth: 0, marginLength: 0 }, [], 0, geometry).positions)
      .toContainEqual({ x_m: 0, y_m: 0 });
    expect(generateRegularPlants(dimensions, { ...inputs, marginWidth: 1.5, marginLength: 0.5 }, [], 0, geometry))
      .toMatchObject({ positions: [], problem: 'noFit' });
  });
});
