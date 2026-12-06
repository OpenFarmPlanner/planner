import { GRAPHIC_PLANNING_PATH } from '../components/hierarchy/details/hierarchyDetailRoutes';
export function individualPlantGraphicPath(planId: number, locationId: number, edit = false) {
  const query = new URLSearchParams({ individualPlan: String(planId), locationId: String(locationId) });
  if (edit) query.set('editIndividualPlan', 'true');
  return `${GRAPHIC_PLANNING_PATH}?${query}`;
}
