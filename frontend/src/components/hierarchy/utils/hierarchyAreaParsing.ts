import { footGridArea, isFootArea } from '../../../utils/measurementConversion';
import { getActiveFormattingLocale, parseLocalizedNumber } from '../../../utils/numberLocalization';
import type { HierarchyRow } from './types';

export const parseAreaExpression = (input: string): number | undefined => {
  const normalizedInput = input.trim().replace(/,/g, '.');
  if (!normalizedInput) {
    return undefined;
  }

  const factors = normalizedInput
    .split(/[*x×]/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (factors.length === 0) {
    return undefined;
  }

  let product = 1;
  for (const factor of factors) {
    if (!/^\d+(\.\d+)?$/.test(factor)) {
      return undefined;
    }
    const numeric = Number.parseFloat(factor);
    if (!Number.isFinite(numeric)) {
      return undefined;
    }
    product *= numeric;
  }

  return Number.isFinite(product) ? product : undefined;
};

const roundToTenth = (value: number): number => Math.round(value * 10) / 10;

/** Area of a parcel or bed as the backend stores it: 0.1 m², exact for sides measured in feet. */
export const areaFromSides = (lengthM: number, widthM: number): number => (
  footGridArea(lengthM, widthM) ?? roundToTenth(lengthM * widthM)
);

/** Rounds an area to 0.1 m²; one measured in feet stays exact (docs/units.md). */
export const normalizeAreaValue = (
  value: number | undefined,
): number | undefined => {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return isFootArea(value) ? Number(value.toFixed(10)) : roundToTenth(value);
};

export const parseAreaValue = (
  value: number | string | undefined,
): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return parseAreaExpression(value);
  }
  return undefined;
};

export const parseDimensionValue = (
  value: number | string | null | undefined,
  locale: string = getActiveFormattingLocale(),
): number | null | undefined => {
  if (value === null) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = parseLocalizedNumber(trimmed, locale);
    return parsed === null ? undefined : parsed;
  }
  return undefined;
};

/** Parcel and bed saves report unreadable dimensions before negative ones. */
export const parseRowMeasurements = (
  row: Pick<HierarchyRow, 'length_m' | 'width_m' | 'area_sqm'>,
  locale: string = getActiveFormattingLocale(),
) => {
  const length = parseDimensionValue(row.length_m, locale);
  const width = parseDimensionValue(row.width_m, locale);

  if (row.length_m != null && length === undefined) {
    return { field: 'length_m', error: 'validation.lengthNotANumber' } as const;
  }
  if (row.width_m != null && width === undefined) {
    return { field: 'width_m', error: 'validation.widthNotANumber' } as const;
  }
  if (length != null && length < 0) {
    return { field: 'length_m', error: 'validation.lengthNonNegative' } as const;
  }
  if (width != null && width < 0) {
    return { field: 'width_m', error: 'validation.widthNonNegative' } as const;
  }

  const area = length != null && width != null
    ? areaFromSides(length, width) : normalizeAreaValue(parseAreaValue(row.area_sqm));
  return { length, width, area };
};

export interface InvalidDimension {
  field: 'length_m' | 'width_m';
  error: string;
}

/**
 * The first length or width a table row cannot be saved with, looked for in
 * `preferredField` first. Empty is allowed; a location's values must be positive.
 */
export const findInvalidDimension = (
  row: Pick<HierarchyRow, 'type' | 'length_m' | 'width_m'>,
  locale: string = getActiveFormattingLocale(),
  preferredField?: string,
): InvalidDimension | null => {
  const dimensions = [
    { field: 'length_m', key: 'length' },
    { field: 'width_m', key: 'width' },
  ] as const;
  const ordered = preferredField === 'width_m' ? [dimensions[1], dimensions[0]] : dimensions;
  for (const { field, key } of ordered) {
    const value = row[field];
    const parsed = parseDimensionValue(value, locale);
    if (value != null && parsed === undefined) {
      return { field, error: `validation.${key}NotANumber` };
    }
    if (parsed == null) continue;
    if (row.type === 'location' && parsed <= 0) {
      return { field, error: 'validation.locationDimensionPositive' };
    }
    if (parsed < 0) {
      return { field, error: `validation.${key}NonNegative` };
    }
  }
  return null;
};
