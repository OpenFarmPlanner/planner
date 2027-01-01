import { useMemo, useRef } from 'react';
import type { GridRowId } from '@mui/x-data-grid';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import type { PlantingPlanRow } from '../pages/plantingPlansUtils';
import type { UnitSystem } from '../utils/measurementConversion';
import { hasExplicitRows } from './explicitRows';
import type { PlantDensity } from './plantDensity';
import { fittingPlanArea } from './planAreaPlants';

/**
 * Whether the area of a new row is still the suggested one or the user's own entry.
 * A suggestion follows bed and period (#3353); a typed area or plant count stays.
 */
export function useAreaSuggestion(system: UnitSystem) {
  const suggestedRef = useRef(new Map<GridRowId, number>());
  // Rows whose plant count came with a suggestion and was not typed since.
  const ownCountRef = useRef(new Set<GridRowId>());
  // Remounts an open area or count editor, which keeps its own text while focused.
  const revisionRef = useRef(new Map<GridRowId, number>());
  const requestRef = useRef(new Map<GridRowId, number>());

  return useMemo(() => {
    /** Starts a recalculation of the row and tells whether no later one replaced it. */
    const startRequest = (rowId: GridRowId): (() => boolean) => {
      const request = (requestRef.current.get(rowId) ?? 0) + 1;
      requestRef.current.set(rowId, request);
      return () => requestRef.current.get(rowId) === request;
    };
    return {
      startRequest,
      isSuggestion: (row: PlantingPlanRow): boolean => {
        if (!row.isNew || isIndividualPlacement(row) || row.parcel || row.site || row.layout) return false;
        // Nothing entered, or nothing was free: there is nothing of the user's to keep.
        if (String(row.area_m2 ?? '') === '') return String(row.plants_count ?? '') === '';
        return suggestedRef.current.get(row.id) === row.area_m2;
      },
      /** The area a free bed area suggests, with the plant count that belongs to it (#3348). */
      suggest: (
        row: PlantingPlanRow, freeAreaSqm: number | null | undefined, density: PlantDensity | null,
      ): Pick<PlantingPlanRow, 'area_m2' | 'plants_count'> => {
        const fitting = freeAreaSqm == null ? 0 : fittingPlanArea(freeAreaSqm, system);
        const area = fitting > 0 ? fitting : undefined;
        if (area === undefined) suggestedRef.current.delete(row.id);
        else suggestedRef.current.set(row.id, area);
        const counts = density !== null && !hasExplicitRows(row);
        if (counts) ownCountRef.current.add(row.id);
        const values = {
          area_m2: area,
          ...(counts ? { plants_count: area === undefined ? null : density.plantsFor(area, row.quantity) } : {}),
        };
        if (Object.entries(values).some(([field, value]) => (
          String(row[field as keyof typeof values] ?? '') !== String(value ?? '')
        ))) revisionRef.current.set(row.id, (revisionRef.current.get(row.id) ?? 0) + 1);
        return values;
      },
      /** The user entered an area or plant count. */
      keepEntry: (rowId: GridRowId, field: 'area_m2' | 'plants_count'): void => {
        suggestedRef.current.delete(rowId);
        if (field === 'plants_count') ownCountRef.current.delete(rowId);
      },
      /** Whether an emptied area takes its plant count with it. */
      hasSuggestedCount: (rowId: GridRowId): boolean => ownCountRef.current.has(rowId),
      revision: (rowId: GridRowId): number => revisionRef.current.get(rowId) ?? 0,
    };
  }, [system]);
}
