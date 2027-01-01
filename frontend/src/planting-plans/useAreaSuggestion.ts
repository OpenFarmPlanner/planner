import { useMemo, useRef } from 'react';
import type { GridRowId } from '@mui/x-data-grid';
import type { PlantingPlanRow } from '../pages/plantingPlansUtils';
import type { UnitSystem } from '../utils/measurementConversion';
import { hasExplicitRows } from './explicitRows';
import type { PlantDensity } from './plantDensity';
import { fittingPlanArea } from './planAreaPlants';

/**
 * The area a new row takes from its bed, and whether the plant count came with it.
 */
export function useAreaSuggestion(system: UnitSystem) {
  // Rows whose plant count came with a suggestion and was not typed since.
  const ownCountRef = useRef(new Set<GridRowId>());

  return useMemo(() => {
    return {
      /** The area a free bed area suggests, with the plant count that belongs to it (#3348). */
      suggest: (
        row: PlantingPlanRow, freeAreaSqm: number | null | undefined, density: PlantDensity | null,
      ): Pick<PlantingPlanRow, 'area_m2' | 'plants_count'> => {
        const fitting = freeAreaSqm == null ? 0 : fittingPlanArea(freeAreaSqm, system);
        const area = fitting > 0 ? fitting : undefined;
        const counts = density !== null && !hasExplicitRows(row);
        if (counts) ownCountRef.current.add(row.id);
        return {
          area_m2: area,
          ...(counts ? { plants_count: area === undefined ? null : density.plantsFor(area, row.quantity) } : {}),
        };
      },
      /** The user entered an area or plant count. */
      keepCount: (rowId: GridRowId): void => { ownCountRef.current.delete(rowId); },
      /** Whether an emptied area takes its plant count with it. */
      hasSuggestedCount: (rowId: GridRowId): boolean => ownCountRef.current.has(rowId),
    };
  }, [system]);
}
