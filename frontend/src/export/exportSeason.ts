import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { getStoredActiveSeasonId } from '../seasons/activeSeasonStorage';

/**
 * Returns the active season ID to scope a table export.
 *
 * Pages can finish loading their own rows before the layout's `/api/seasons/`
 * request resolves; during that window `context.activeSeason` is still `null`
 * even though `localStorage` already holds the active season ID sent on every
 * API request. Fall back to the stored ID until `activeSeasonLoaded` is true,
 * while still rejecting mismatches once seasons have loaded or if storage
 * changes mid-export.
 */
export function resolveExportSeasonId(
  projectId: number | null,
  context: Pick<RootLayoutOutletContext, 'activeSeason' | 'activeSeasonLoaded'> | null,
): number | null {
  if (context?.activeSeason?.id != null) {
    return context.activeSeason.id;
  }
  if (context?.activeSeasonLoaded || projectId == null) {
    return null;
  }
  return getStoredActiveSeasonId(projectId);
}
