import type { IndividualPlacementParent } from '../api/types';
import { createTransientId } from '../utils/transientId';
import { GRAPHIC_PLANNING_PATH } from '../components/hierarchy/details/hierarchyDetailRoutes';

export interface IndividualCreationTarget {
  parent: IndividualPlacementParent;
  locationId: number;
  /** Free placement from the workspace toolbar: keeps the camera and allows no count-only plan. */
  free?: boolean;
}

export function individualPlantGraphicPath(planId: number, locationId: number, edit = false) {
  const query = new URLSearchParams({ individualPlan: String(planId), locationId: String(locationId) });
  if (edit) query.set('editIndividualPlan', 'true');
  return `${GRAPHIC_PLANNING_PATH}?${query}`;
}

// A browser history entry names the one-shot action. Its payload lives only
// in the tab that issued it and is released once the editor has accepted it.
let pendingCreation: { key: string; projectId: number | null; seasonId: number; target: IndividualCreationTarget } | null = null;

export function requestIndividualCreation(projectId: number | null, seasonId: number, target: IndividualCreationTarget): string {
  const key = createTransientId('individual-creation');
  pendingCreation = { key, projectId, seasonId, target };
  return key;
}

export function getIndividualCreation(key: unknown, projectId: number | null, seasonId?: number) {
  return pendingCreation && pendingCreation.key === key && pendingCreation.projectId === projectId && pendingCreation.seasonId === seasonId
    ? pendingCreation.target : null;
}

export function consumeIndividualCreation(key: unknown): void {
  if (pendingCreation?.key === key) pendingCreation = null;
}
