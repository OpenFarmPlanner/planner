import { describe, expect, it } from 'vitest';
import { generateRows, limitingRowClearance, rowLayoutMargins } from '../planting-plans/plantLayouts';
import { individualSpacingDiagnostics, individualSpacingRecommendation, rowSpacingDiagnostics, spacingComparisonPrecision } from '../pages/plantingSpacingDiagnostics';

const plant = (key: string, x_m: number, y_m: number, diameter: number | null = 10) => ({ key, x_m, y_m, diameter });

const recommendations = { in_row_m: 4, row_m: 6 };
const fitInput = { widthM: 5, lengthM: 10, direction: 'along_length' as const,
  inRowSpacingM: 4, rowSpacingM: 6, plantDiameterM: 10 };

describe('Graphic planting spacing', () => {
  it('explains overlap at the exact recommended spacing, even with floating point noise', () => {
    const [diagnostic, ...rest] = individualSpacingDiagnostics([plant('a', 0.1, 0), plant('b', 4.1, 0)], [], 4, null);
    expect(rest).toHaveLength(0);
    expect(diagnostic).toMatchObject({ recommended: 4, overlapFree: 10, shortfall: false, overlap: true });
    expect(diagnostic.actual).toBeCloseTo(4);
    expect(spacingComparisonPrecision(diagnostic, 'de-DE')).toBe(3);
  });

  it('distinguishes a genuine shortfall that would otherwise round to equality', () => {
    const [diagnostic] = individualSpacingDiagnostics([plant('a', 0, 0, 3), plant('b', 0.26, 3.99, 3)], [], 4, null);
    expect(diagnostic).toMatchObject({ recommended: 4, overlapFree: 3, shortfall: true, overlap: false });
    expect(diagnostic.actual.toFixed(2)).toBe('4.00');
    expect(diagnostic.actual.toFixed(spacingComparisonPrecision(diagnostic, 'de-DE'))).toBe('3.998');
    expect(spacingComparisonPrecision({ ...diagnostic, actual: 3.99997 }, 'de-DE')).toBe(5);
    expect(spacingComparisonPrecision({ ...diagnostic, actual: 3.9995 }, 'de-DE')).toBe(4);
  });

  it('uses the radii of the actual neighboring pair and omits unknown diameters', () => {
    const subject = [plant('a', 0, 0, 10)];
    expect(individualSpacingDiagnostics(subject, [plant('b', 6, 0, 4)], 4, 'a')).toMatchObject([
      { actual: 6, overlapFree: 7, recommended: null, overlap: true, shortfall: false },
    ]);
    expect(individualSpacingDiagnostics(subject, [plant('b', 7, 0, 4)], 4, 'a')).toEqual([]);
    expect(individualSpacingDiagnostics(subject, [plant('b', 1, 0, null)], 4, 'a')).toEqual([]);
    expect(individualSpacingDiagnostics(subject, [], 4, null)).toEqual([]);
    expect(individualSpacingDiagnostics([], [plant('b', 6, 0, 4)], 4, null)).toEqual([]);
  });

  it('only considers pairs involving the selected plant and keeps shortfall independent of diameter', () => {
    const plants = [plant('a', 0, 0, null), plant('b', 0, 2, null), plant('c', 10, 0, null)];
    expect(individualSpacingDiagnostics(plants, [], 4, 'c')).toEqual([]);
    expect(individualSpacingDiagnostics(plants, [], 4, 'a')).toMatchObject([
      { actual: 2, overlapFree: null, recommended: 4, overlap: false, shortfall: true },
    ]);
    expect(individualSpacingDiagnostics(plants, [], null, null)).toEqual([]);
  });

  it('distinguishes the existing row-only recommendation from within-row spacing for individual placement', () => {
    expect(individualSpacingRecommendation(4, 6)).toEqual({ distance: 4, fromRows: false });
    const { distance, fromRows } = individualSpacingRecommendation(null, 6);
    expect(distance).toBe(6);
    const plants = [plant('a', 0, 0, null), plant('b', 4, 0, null)];
    expect(individualSpacingDiagnostics(plants, [], distance, 'a', fromRows)).toMatchObject([
      { actual: 4, recommended: 6, rowRecommendation: true, overlap: false, shortfall: true },
    ]);
    expect(individualSpacingRecommendation(null, null)).toEqual({ distance: null, fromRows: false });
  });

  it('uses distinct pitches and recommendations for each axis and respects the cap', () => {
    const options = { ...fitInput, widthM: 18, lengthM: 20, inRowSpacingM: 4, rowSpacingM: 3, plantDiameterM: 4 };
    const chosen = { in_row_m: 4, row_m: 3 };
    expect(rowSpacingDiagnostics(generateRows(options), chosen, recommendations, 4)).toMatchObject([
      { axis: 'betweenRows', actual: 3, chosen: 3, recommended: 6, overlapFree: 4, overlap: true, shortfall: true },
    ]);
    expect(rowSpacingDiagnostics(generateRows({ ...options, plantLimit: 1 }), chosen, recommendations, 4)).toEqual([]);
    expect(rowSpacingDiagnostics(generateRows({ ...options, singleRow: true }), chosen, recommendations, 4)).toEqual([]);
  });

  it('reports the blocking clearance using exactly the margins used by the row preview', () => {
    const size = { width: fitInput.widthM, height: fitInput.lengthM };
    const automatic = rowLayoutMargins(size, fitInput.direction, recommendations, fitInput);
    expect(limitingRowClearance(size, automatic)).toEqual({ axis: 'width', extent: 5, required: 10 });
    expect(generateRows(fitInput).plantCount).toBe(0);
    const overrides = { ...fitInput, marginWidthM: 0, marginLengthM: 0 };
    expect(limitingRowClearance(size, rowLayoutMargins(size, fitInput.direction, recommendations, overrides))).toBeUndefined();
    expect(generateRows(overrides)).toMatchObject({ rowCount: 1, plantCount: 3 });
    const caps = { ...overrides, plantLimit: 1 };
    expect(generateRows(caps)).toMatchObject({ capacity: 3, plantCount: 1 });
    expect(limitingRowClearance(size, { ...automatic, marginWidth: 0, marginLength: 6 }))
      .toEqual({ axis: 'length', extent: 10, required: 12 });
  });
});
