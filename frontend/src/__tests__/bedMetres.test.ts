import { describe, expect, it } from 'vitest';
import { areaFromBedMetres, bedMetresFromArea, resolveBedMetresWidth } from '../planting-plans/bedMetres';

const seasonWidths = new Map<number, number | null>([[7, 1.2], [8, null]]);
const seasonWidth = (bedId: number) => seasonWidths.get(bedId);

describe('bed metres (#2362)', () => {
  it('divides the saved plan by the width recorded for its bed, not the season list', () => {
    expect(resolveBedMetresWidth({ bedId: 7, savedBedId: 7, savedBedWidthM: 0.8 }, seasonWidth, 1))
      .toEqual({ kind: 'bed', widthM: 0.8 });
  });

  it('uses the season width of a bed chosen in an unsaved edit', () => {
    expect(resolveBedMetresWidth({ bedId: 7, savedBedId: 3, savedBedWidthM: 0.8 }, seasonWidth, 1))
      .toEqual({ kind: 'bed', widthM: 1.2 });
  });

  it('never substitutes the default for an assigned bed without a width', () => {
    expect(resolveBedMetresWidth({ bedId: 7, savedBedId: 7, savedBedWidthM: null }, seasonWidth, 1))
      .toEqual({ kind: 'unavailable', reason: 'bedWithoutWidth' });
    expect(resolveBedMetresWidth({ bedId: 8, savedBedId: null, savedBedWidthM: null }, seasonWidth, 1))
      .toEqual({ kind: 'unavailable', reason: 'bedWithoutWidth' });
  });

  it('assumes the project default only without a bed', () => {
    expect(resolveBedMetresWidth({ bedId: null, savedBedId: null, savedBedWidthM: null }, seasonWidth, 0.75))
      .toEqual({ kind: 'assumed', widthM: 0.75 });
    for (const missing of [null, undefined, 0, -1]) {
      expect(resolveBedMetresWidth({ bedId: null, savedBedId: null, savedBedWidthM: null }, seasonWidth, missing))
        .toEqual({ kind: 'unavailable', reason: 'noWidth' });
    }
  });

  it('converts between area and bed metres', () => {
    expect(areaFromBedMetres(5, 0.8)).toBe(4);
    expect(bedMetresFromArea(8, 0.8)).toBe(10);
    // 4 m² at 0.8 m plus 6 m² at 1.2 m are 10 equivalent metres in total.
    expect(bedMetresFromArea(4, 0.8)! + bedMetresFromArea(6, 1.2)!).toBe(10);
    expect(areaFromBedMetres(10.5, 1.2)).toBe(12.6);
    expect(bedMetresFromArea(0, 0.8)).toBe(0);
    expect(bedMetresFromArea(null, 0.8)).toBeNull();
    expect(bedMetresFromArea(-1, 0.8)).toBeNull();
  });
});
