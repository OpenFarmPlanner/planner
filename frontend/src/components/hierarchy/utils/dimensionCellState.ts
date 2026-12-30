// Pure dimension/area logic for the hierarchy grid: derives displayed area
// values and per-cell completeness state (used to highlight missing dimensions).

import type { UnitSystem } from '../../../utils/measurementConversion';
import type { Measurements } from '../../../utils/measurements';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';
import { areaFromSides } from './hierarchyAreaParsing';
import type { HierarchyRow } from './types';

export type DimensionCellType = 'length' | 'width' | 'area';

export interface DimensionRowState {
  hasLength: boolean;
  hasWidth: boolean;
  hasAreaValue: boolean;
}

/** Computed area in m² for a row: length × width (rounded to 0.1, in a project
 * with US customary units exact for sides in feet) when both are set, otherwise
 * the stored area value. A location has no stored area: its gross
 * area exists only when both optional dimensions do (#1190). */
export const calculateAreaValue = (
  row: Pick<HierarchyRow, 'type' | 'length_m' | 'width_m' | 'area_sqm'>, system: UnitSystem = 'metric',
): number | string | undefined => {
  const length = typeof row.length_m === 'number' ? row.length_m : null;
  const width = typeof row.width_m === 'number' ? row.width_m : null;
  if (length !== null && width !== null) {
    return system === 'metric' ? Math.round(length * width * 10) / 10 : areaFromSides(length, width);
  }

  return row.type === 'location' ? undefined : row.area_sqm;
};

export const parseNumericValue = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const parsed = Number.parseFloat(trimmed.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

/** Display text of a dimension or area cell in the given formatting locale;
 * empty for a missing value. Display only: the row keeps the numeric value. */
export const formatDimensionDisplayValue = (value: unknown, locale: string): string => {
  const numericValue = parseNumericValue(value);
  if (numericValue === undefined) {
    return value === null || value === undefined ? '' : String(value);
  }
  return formatLocalizedNumber(numericValue, locale);
};

/** Texts for the bed-area-exceeds-field message, from square metres; two
 * fraction digits in a metric project. */
export const formatBedAreaOverflowValues = (
  sum: number,
  max: number,
  measurements: Measurements,
): { sum: string; max: string; unit: string } => {
  const options = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return {
    sum: measurements.number(sum, 'area', options),
    max: measurements.number(max, 'area', options),
    unit: measurements.unit('area'),
  };
};

/** Which dimensions a field/bed row currently has. Returns null for row types
 * (e.g. locations) that do not carry dimensions. */
export const getDimensionRowState = (row: HierarchyRow): DimensionRowState | null => {
  if (row.type !== 'field' && row.type !== 'bed') {
    return null;
  }
  const lengthValue = parseNumericValue(row.length_m);
  const widthValue = parseNumericValue(row.width_m);
  const areaValue = parseNumericValue(row.area_sqm);
  return {
    hasLength: Number.isFinite(lengthValue ?? NaN),
    hasWidth: Number.isFinite(widthValue ?? NaN),
    hasAreaValue: Number.isFinite(areaValue ?? NaN),
  };
};

/** A dimension cell is incomplete when its own value is missing; the area cell
 * is complete if an area is stored or both length and width are present. */
export const isDimensionCellIncomplete = (type: DimensionCellType, rowState: DimensionRowState): boolean => {
  if (type === 'length') {
    return !rowState.hasLength;
  }
  if (type === 'width') {
    return !rowState.hasWidth;
  }
  return !(rowState.hasAreaValue || (rowState.hasLength && rowState.hasWidth));
};
