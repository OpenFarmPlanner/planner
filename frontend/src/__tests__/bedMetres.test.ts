import { isFootArea, toDisplayMeasurement, toMetricMeasurement } from '../utils/measurementConversion';
import { describe, expect, it } from 'vitest';
import {
  areaFromBedMetres, bedMetresFromArea, resolveBedMetresWidth,
  type BedMetresWidthSource, type SeasonBedWidth,
} from '../planting-plans/bedMetres';

const seasonBeds = new Map<number, SeasonBedWidth>([
  [7, { widthM: 1.2, viewDate: '2026-06-01', history: [{ effective_from: '2026-01-01', width_m: 1.2 }] }],
  [8, { widthM: null, viewDate: '2026-06-01', history: [{ effective_from: '2026-01-01', width_m: null }] }],
  // Widened, then left without a width, then measured again.
  [9, {
    widthM: 1.5, viewDate: '2026-06-01',
    history: [
      { effective_from: '2026-03-01', width_m: 1 },
      { effective_from: '2026-05-01', width_m: 1.5 },
      { effective_from: '2026-08-01', width_m: null },
      { effective_from: '2026-10-01', width_m: 2 },
    ],
  }],
]);
const seasonBed = (bedId: number) => seasonBeds.get(bedId);

/** An unsaved row on a bed. */
const open = (bedId: number | null, planDate: string | null): BedMetresWidthSource => (
  { bedId, planDate, savedBedId: undefined, savedPlanDate: undefined, savedBedWidthM: undefined }
);
/** A saved row as loaded. */
const saved = (planDate: string | null, savedBedWidthM: number | null): BedMetresWidthSource => (
  { bedId: 9, planDate, savedBedId: 9, savedPlanDate: planDate, savedBedWidthM }
);

describe('bed metres (#2362)', () => {
  const resolve = (source: BedMetresWidthSource, projectDefault: number | null = 1) => (
    resolveBedMetresWidth(source, seasonBed, projectDefault)
  );

  it('uses the server answer for the saved bed and date', () => {
    expect(resolve(saved('2026-06-01', 0.8))).toEqual({ kind: 'bed', widthM: 0.8 });
    expect(resolve(saved(null, 0.8))).toEqual({ kind: 'bed', widthM: 0.8 });
  });

  it('reads the width recorded on the plan date after the date or bed changes', () => {
    const widthOn = (planDate: string) => resolve({ ...saved('2026-06-01', 1.5), planDate });

    expect(widthOn('2026-04-30')).toEqual({ kind: 'bed', widthM: 1 });
    expect(widthOn('2026-05-01')).toEqual({ kind: 'bed', widthM: 1.5 });
    expect(widthOn('2026-12-01')).toEqual({ kind: 'bed', widthM: 2 });
    expect(resolve({ ...saved('2026-04-01', 1), bedId: 7 })).toEqual({ kind: 'bed', widthM: 1.2 });
  });

  it('reads the season view date for a plan without a planting date', () => {
    expect(resolve(open(9, null))).toEqual({ kind: 'bed', widthM: 1.5 });
  });

  it('never reads a later width and names the date it is recorded from', () => {
    expect(resolve(open(9, '2026-02-28'))).toEqual(
      { kind: 'unavailable', reason: 'widthRecordedLater', recordedFrom: '2026-03-01' },
    );
    expect(resolve(open(9, '2026-09-01'))).toEqual(
      { kind: 'unavailable', reason: 'widthRecordedLater', recordedFrom: '2026-10-01' },
    );
    expect(resolve(saved('2026-02-28', null))).toEqual(
      { kind: 'unavailable', reason: 'widthRecordedLater', recordedFrom: '2026-03-01' },
    );
  });

  it('never substitutes the default for an assigned bed without a width', () => {
    expect(resolve(open(8, '2026-04-01'))).toEqual({ kind: 'unavailable', reason: 'bedWithoutWidth' });
    expect(resolve(open(99, '2026-04-01'))).toEqual({ kind: 'unavailable', reason: 'bedWithoutWidth' });
  });

  it('takes the list width of a response without a history', () => {
    const bed = { widthM: 1.2, viewDate: undefined, history: undefined };
    expect(resolveBedMetresWidth(open(7, '2026-04-01'), () => bed, 1)).toEqual({ kind: 'bed', widthM: 1.2 });
  });

  it('assumes the project default only without a bed', () => {
    expect(resolve(open(null, '2026-04-01'), 0.75)).toEqual({ kind: 'assumed', widthM: 0.75 });
    for (const missing of [null, 0, -1]) {
      expect(resolve(open(null, '2026-04-01'), missing)).toEqual({ kind: 'unavailable', reason: 'noWidth' });
    }
  });

  it('converts between area and bed metres', () => {
    expect(areaFromBedMetres(5, 0.8, 'metric')).toBe(4);
    expect(bedMetresFromArea(8, 0.8)).toBe(10);
    // 4 m² at 0.8 m plus 6 m² at 1.2 m are 10 equivalent metres in total.
    expect(bedMetresFromArea(4, 0.8)! + bedMetresFromArea(6, 1.2)!).toBe(10);
    expect(areaFromBedMetres(10.5, 1.2, 'metric')).toBe(12.6);
    // 20 bed feet at 2.5 ft are exactly 50 ft².
    expect(areaFromBedMetres(6.096, 0.762, 'metric')).toBe(4.645152);
    expect(bedMetresFromArea(0, 0.8)).toBe(0);
    expect(bedMetresFromArea(null, 0.8)).toBeNull();
    expect(bedMetresFromArea(-1, 0.8)).toBeNull();
    expect(bedMetresFromArea(Number.NaN, 0.8)).toBeNull();
  });

  it('reads bed feet back as typed at a bed width in metres', () => {
    // 10 ft at 0.75 m are 2.286 m²; 2.29 m² would show 10.02 ft.
    expect(areaFromBedMetres(3.048, 0.75, 'metric')).toBe(2.29);
    for (const widthM of [0.75, 0.8, 1.2, 0.33, 1.25]) {
      for (const feet of [0.5, 1, 3.25, 10, 32.81, 99.99, 100]) {
        const metres = toMetricMeasurement(feet, 'length', 'us_customary');
        const area = areaFromBedMetres(metres, widthM, 'us_customary');
        expect(toDisplayMeasurement(bedMetresFromArea(area, widthM)!, 'length', 'us_customary')).toBe(feet);
        expect(Number(area.toFixed(2)) === area || isFootArea(area)).toBe(true);
      }
    }
    // The full length of a bed of 10 m still gives its area.
    expect(areaFromBedMetres(10.000488, 0.75, 'us_customary')).toBe(7.5);
  });
});
