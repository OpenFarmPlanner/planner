import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Bed, BedLayoutEntry, Field, PlantingPlan } from '../api/types';
import { storedBedUnitsPerMeter } from '../pages/graphicalAreaGeometry';
import { directParcelCrops, followParcelLength, previewParcelBeds, withPreviewedLengths } from '../pages/graphicalParcelLength';

interface Size { length: number; width: number }
interface SharedCase {
  name: string;
  from: Size;
  to: Size;
  beds: { id: number; length: number | null; width: number | null; x?: number; y?: number; across?: boolean; area?: number }[];
  crops?: (Size & { x: number; y: number })[];
  plants?: { x: number; y: number }[];
  expected: Record<string, { length: number | null; y: number | null }>;
}
const fixture = JSON.parse(readFileSync(
  resolve(process.cwd(), '../tests/fixtures/beds_follow_parcel.json'), 'utf8',
)) as {
  cases: SharedCase[];
  storedPositions: { from: Size; to: Size; position: { x: number; y: number }; expected: { x: number; y: number } }[];
};
const parcel = ({ length, width }: Size) => ({ id: 1, name: 'P', location: 1, length_m: length, width_m: width }) as Field;
const plansOf = ({ crops = [], plants = [] }: SharedCase) => [
  ...crops.map((crop, index) => ({
    id: index + 1, parcel: 1, placement_mode: 'area',
    layout: { kind: 'area', x_m: crop.x, y_m: crop.y, width_m: crop.width, length_m: crop.length },
  })),
  ...(plants.length ? [{
    id: 99, parcel: 1, individual_positions: plants.map(({ x, y }, index) => ({ id: String(index), x_m: x, y_m: y })),
  }] : []),
] as unknown as PlantingPlan[];

describe('beds that follow the length of their parcel', () => {
  it.each(fixture.cases)('$name', shared => {
    const size = { lengthM: shared.to.length, widthM: shared.to.width };
    const followed = followParcelLength({ lengthM: shared.from.length, widthM: shared.from.width }, size, shared.beds.map(bed => ({
      id: bed.id, lengthM: bed.length, widthM: bed.width, areaSqm: bed.area ?? null, across: Boolean(bed.across),
      place: bed.x === undefined || bed.y === undefined ? null : { x: bed.x, y: bed.y },
    })), directParcelCrops(1, plansOf(shared)));
    for (const bed of shared.beds) {
      const expected = shared.expected[bed.id];
      const actual = followed?.get(bed.id) ?? { lengthM: bed.length, place: { x: bed.x, y: bed.y } };
      expect(actual.lengthM).toBe(expected.length);
      if (expected.y === null) expect(actual.place).toBeNull();
      else expect(actual.place?.y).toBeCloseTo(expected.y, 9);
    }
  });

  it('keeps a saved position at its place in metres like the server', () => {
    for (const { from, to, position, expected } of fixture.storedPositions) {
      const before = storedBedUnitsPerMeter(parcel(from))!;
      const after = storedBedUnitsPerMeter(parcel(to))!;
      expect(position.x / before.x * after.x).toBeCloseTo(expected.x, 9);
      expect(position.y / before.y * after.y).toBeCloseTo(expected.y, 9);
    }
  });
});

describe('the preview while a parcel is resized', () => {
  const saved = parcel({ length: 20, width: 10 });
  const units = storedBedUnitsPerMeter(saved)!;
  const beds = [
    { id: 1, name: 'A', field: 1, length_m: 20, width_m: 1.2 },
    { id: 2, name: 'B', field: 1, length_m: 12, width_m: 1.2 },
    { id: 3, name: 'Elsewhere', field: 2, length_m: 20, width_m: 1.2 },
  ] as Bed[];
  const layouts: Record<number, BedLayoutEntry> = {
    1: { bed: 1, location: 1, x: units.x, y: 0 },
    2: { bed: 2, location: 1, x: 3 * units.x, y: 5 * units.y },
  };
  const crops = { layouts: [], plants: [] };
  const preview = (lengthM: number, widthM = 10) => previewParcelBeds(saved, { lengthM, widthM }, beds, layouts, crops);

  it('shows the new lengths and positions of this parcel only', () => {
    const shorter = preview(15)!;
    expect(withPreviewedLengths(beds, shorter).map(bed => bed.length_m)).toEqual([15, 12, 20]);
    const after = storedBedUnitsPerMeter(parcel({ length: 15, width: 10 }))!;
    expect(shorter.layouts[2].y / after.y).toBeCloseTo(3, 9);
    expect(shorter.layouts[3]).toBeUndefined();
  });

  it('depends on the size alone, so dragging back to the start changes nothing', () => {
    preview(10);
    expect(preview(20)).toBeNull();
    expect(withPreviewedLengths(beds, null)).toBe(beds);
    expect(beds.map(bed => bed.length_m)).toEqual([20, 12, 20]);
  });

  it('leaves the beds alone when only the width changes', () => {
    expect(preview(20, 2)).toBeNull();
  });
});
