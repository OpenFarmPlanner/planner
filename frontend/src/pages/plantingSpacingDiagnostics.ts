import type { StemCoordinates } from '../api/types';
import type { GeneratedRows } from '../planting-plans/plantLayouts';
import { METRIC_GRID } from '../utils/metreGrid';
import { formatLocalizedNumber } from '../utils/numberLocalization';


type SpacingAxis = 'inRow' | 'betweenRows';

export interface SpacingComparison {
  actual: number;
  recommended: number | null;
  overlapFree: number | null;
  chosen?: number;
  axis?: SpacingAxis;
  rowRecommendation?: boolean;
  pair?: [string, string];
  shortfall: boolean;
  overlap: boolean;
}

interface DiagnosticPlant extends StemCoordinates {
  key: string;
  diameter: number | null;
  label?: string;
}

export function positiveMetres(value: unknown): number | null {
  const metres = Number(value);
  return Number.isFinite(metres) && metres > 0 ? metres : null;
}

/** Free individual placements use the existing row-spacing fallback, with its source visible. */
export function individualSpacingRecommendation(withinRow: unknown, fallback: unknown) {
  const plantSpacing = positiveMetres(withinRow);
  const rowSpacing = positiveMetres(fallback);
  return { distance: plantSpacing ?? rowSpacing, fromRows: plantSpacing === null && rowSpacing !== null };
}

function compareSpacing(actual: number, recommended: number | null, overlapFree: number | null, tolerance: number): SpacingComparison {
  return {
    actual, recommended, overlapFree,
    shortfall: recommended !== null && recommended - actual > tolerance,
    overlap: overlapFree !== null && overlapFree - actual > tolerance,
  };
}

/** Within a draft, compare plant spacing. Across plans, only compare known circles. */
export function individualSpacingDiagnostics(plants: readonly DiagnosticPlant[], neighbors: readonly DiagnosticPlant[],
  recommended: number | null, selectedKey: string | null, fromRows = false,
  tolerance = METRIC_GRID.distanceTolerance): SpacingComparison[] {
  let shortfall: SpacingComparison | undefined;
  let overlap: SpacingComparison | undefined;
  let largestOverlap = tolerance;
  const checkPair = (plant: DiagnosticPlant, other: DiagnosticPlant, reference: number | null) => {
    const overlapFree = plant.diameter !== null && other.diameter !== null ? (plant.diameter + other.diameter) / 2 : null;
    const threshold = Math.max(reference ?? 0, overlapFree ?? 0);
    const squared = (plant.x_m - other.x_m) ** 2 + (plant.y_m - other.y_m) ** 2;
    if (!(squared < threshold ** 2)) return;
    const actual = Math.sqrt(squared);
    const comparison = compareSpacing(actual, reference, overlapFree, tolerance);
    if (reference !== null && fromRows) comparison.rowRecommendation = true;
    if (plant.label && other.label) comparison.pair = [plant.label, other.label];
    if (comparison.shortfall && (!shortfall || actual < shortfall.actual)) shortfall = comparison;
    if (overlapFree !== null && overlapFree - actual > largestOverlap) {
      largestOverlap = overlapFree - actual;
      overlap = comparison;
    }
  };
  if (selectedKey) {
    const selected = plants.find(plant => plant.key === selectedKey);
    if (!selected) return [];
    for (const plant of plants) if (plant !== selected) checkPair(selected, plant, recommended);
    for (const neighbor of neighbors) checkPair(selected, neighbor, null);
  } else {
    plants.forEach((plant, index) => {
      for (let previous = 0; previous < index; previous += 1) checkPair(plant, plants[previous], recommended);
      for (const neighbor of neighbors) checkPair(plant, neighbor, null);
    });
  }
  if (shortfall?.overlap) return [shortfall];
  if (overlap?.shortfall) return [overlap];
  return [overlap, shortfall].filter((comparison): comparison is SpacingComparison => Boolean(comparison));
}

/** A capped layout may have no pair in one direction, even when its spacing on that axis is set. */
export function rowSpacingDiagnostics(rows: GeneratedRows | null, spacing: { in_row_m: number; row_m: number } | null,
  recommended: { in_row_m: number | null; row_m: number | null }, diameter: number | null,
  tolerance = METRIC_GRID.distanceTolerance): SpacingComparison[] {
  if (!rows || !spacing) return [];
  const candidates = [
    { axis: 'inRow', hasPair: rows.plantsPerRow > 1, actual: spacing.in_row_m, recommended: recommended.in_row_m },
    { axis: 'betweenRows', hasPair: rows.rowCount > 1, actual: spacing.row_m, recommended: recommended.row_m },
  ] as const;
  return candidates.flatMap(({ axis, hasPair, actual, recommended: reference }) => {
    if (!hasPair) return [];
    const comparison = compareSpacing(actual, reference, diameter, tolerance);
    if (!comparison.shortfall && !comparison.overlap) return [];
    return [{ ...comparison, axis, ...(reference !== null && Math.abs(actual - reference) > tolerance && { chosen: actual }) }];
  });
}

/** Keep common values compact, but never round a real shortfall or overlap to apparent equality. */
export function spacingComparisonPrecision({ actual, recommended, overlapFree, shortfall, overlap }: SpacingComparison, locale: string) {
  const thresholds = [shortfall ? recommended : null, overlap ? overlapFree : null];
  for (let digits = 3; digits <= 9; digits += 1) {
    const format = (value: number) => formatLocalizedNumber(value, locale, { maximumFractionDigits: digits });
    const measured = format(actual);
    if (thresholds.every(value => value === null || measured !== format(value))) return digits;
  }
  return 9;
}
