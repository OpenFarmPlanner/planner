import type { Bed, Field } from '../../../api/api';
import { exceedsArea } from '../../../utils/measurementConversion';
import { parseAreaValue } from './hierarchyAreaParsing';

interface ParcelMeasurements {
  length?: number | null;
  width?: number | null;
  area?: number;
}

/**
 * The bed total and the parcel area it exceeds after a save, or null when the beds fit.
 *
 * Beds are shortened with their parcel, so a shorter one counts at most its new length.
 * The server decides which beds follow (beds_follow_parcel.py); this only avoids refusing
 * a save that it accepts.
 */
export function bedAreaOverflow(
  beds: readonly Bed[], parcel: Field | undefined, parcelId: number, next: ParcelMeasurements,
): { sum: number; limit: number } | null {
  if (next.area === undefined) return null;
  const oldLength = parcel?.length_m;
  const shortened = oldLength && next.length && next.length < oldLength ? next.length : null;
  const runsAcross = (length: number) => (
    oldLength != null && parcel?.width_m != null && length > oldLength && length <= parcel.width_m
  );
  const sum = beds.filter(bed => bed.field === parcelId).reduce((total, bed) => {
    if (shortened && bed.length_m && bed.width_m) {
      return total + bed.width_m * (runsAcross(bed.length_m) ? bed.length_m : Math.min(bed.length_m, shortened));
    }
    return total + (parseAreaValue(bed.area_sqm) ?? 0);
  }, 0);
  // Stored areas are rounded; beds that fill the parcel are compared by their sides.
  const limit = shortened && next.width ? Math.max(next.area, shortened * next.width) : next.area;
  return exceedsArea(sum, limit) ? { sum, limit: next.area } : null;
}
