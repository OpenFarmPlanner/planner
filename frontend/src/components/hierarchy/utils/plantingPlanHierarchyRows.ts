import type { Bed, Field, GrowingAreaPlanSummary, Location } from '../../../api/types';
import { isIndividualPlacement } from '../../../pages/individualPlantGeometry';
import { compareHierarchyNames, type HierarchySortConfig } from './hierarchyUtils';
import type { HierarchyRow, PlannedPlantCount } from './types';

// Keep the existing visibility and width preferences for the renamed column.
export const PLANNED_PLANT_COUNT_FIELD = 'individualPlantCount';

export interface PlantingPlanHierarchyRow extends HierarchyRow {
  type: 'plantingPlan';
  id: string;
  parentId: string | number;
  fieldId?: number;
  locationId: number;
  name: string;
  plantingPlanId: number;
  plannedPlantCount: PlannedPlantCount;
}

interface PlantRows {
  rows: readonly PlantingPlanHierarchyRow[];
  children: ReadonlyMap<HierarchyRow['id'], readonly PlantingPlanHierarchyRow[]>;
  counts: ReadonlyMap<HierarchyRow['id'], PlannedPlantCount>;
}

export const EMPTY_PLANTING_PLAN_HIERARCHY: PlantRows = { rows: [], children: new Map(), counts: new Map() };

function addCount(previous: PlannedPlantCount | undefined, count: PlannedPlantCount): PlannedPlantCount {
  if (!previous) return count;
  return {
    quantity: previous.quantity === null && count.quantity === null
      ? null : (previous.quantity ?? 0) + (count.quantity ?? 0),
    estimated: previous.estimated || count.estimated,
    hasUnknown: previous.hasUnknown || count.hasUnknown,
  };
}

/** Project one row per plan, and count each plan once on its actual ancestor chain. */
export function indexPlantingPlanHierarchy(
  plans: readonly GrowingAreaPlanSummary[], locations: readonly Location[], fields: readonly Field[], beds: readonly Bed[],
): PlantRows {
  if (plans.length === 0) return EMPTY_PLANTING_PLAN_HIERARCHY;
  const locationIds = new Set(locations.map(location => location.id));
  const fieldById = new Map(fields.map(field => [field.id, field]));
  const bedById = new Map(beds.map(bed => [bed.id, bed]));
  const rows: PlantingPlanHierarchyRow[] = [];
  const children = new Map<HierarchyRow['id'], PlantingPlanHierarchyRow[]>();
  const counts = new Map<HierarchyRow['id'], PlannedPlantCount>();
  const seen = new Set<number>();
  for (const plan of plans) {
    if (!plan.id || seen.has(plan.id)) continue;
    const bed = plan.bed == null ? undefined : bedById.get(plan.bed);
    const fieldId = bed?.field ?? plan.parcel;
    const field = fieldId == null ? undefined : fieldById.get(fieldId);
    const locationId = field?.location ?? plan.site;
    if (locationId == null || !locationIds.has(locationId)
      || (plan.bed != null && !bed) || (fieldId != null && !field)) continue;
    const locationRowId = `location-${locationId}`;
    const fieldRowId = field?.id === undefined ? null : `field-${field.id}`;
    const parentId = bed?.id ?? fieldRowId ?? locationRowId;
    const count: PlannedPlantCount = {
      quantity: plan.plants_count,
      estimated: plan.plants_count !== null && plan.plant_count_method === 'area',
      hasUnknown: plan.plants_count === null,
    };
    const isIndividual = isIndividualPlacement(plan);
    const crop = plan.crop_display_name || plan.crop_name || '';
    const row: PlantingPlanHierarchyRow = {
      id: `individual-plan-${plan.id}`, type: 'plantingPlan', parentId,
      level: 1 + (field ? 1 : 0) + (bed ? 1 : 0),
      locationId, fieldId: field?.id, plantingPlanId: plan.id,
      name: plan.crop_variety ? `${crop} (${plan.crop_variety})` : crop,
      plannedPlantCount: count,
      isIndividualPlan: isIndividual,
      individualPendingCount: isIndividual ? plan.pending_plants_count ?? undefined : undefined,
      plantingPlanCarriedOver: plan.carried_over,
    };
    seen.add(plan.id);
    rows.push(row);
    const group = children.get(parentId) ?? [];
    group.push(row);
    children.set(parentId, group);
    for (const ancestor of [locationRowId, ...(fieldRowId ? [fieldRowId] : []), ...(bed?.id !== undefined ? [bed.id] : [])]) {
      counts.set(ancestor, addCount(counts.get(ancestor), count));
    }
  }
  return { rows, children, counts };
}

export function projectPlantingPlanHierarchyRows(
  rows: HierarchyRow[], plans: PlantRows, expanded: ReadonlySet<HierarchyRow['id']>, sort?: HierarchySortConfig,
): HierarchyRow[] {
  if (!plans.rows.length) return rows;
  const direction = sort?.field === 'name' && sort.direction === 'desc' ? -1 : 1;
  const result: HierarchyRow[] = [];
  for (const row of rows) {
    const count = plans.counts.get(row.id);
    const children = plans.children.get(row.id);
    const isOpen = expanded.has(row.id);
    result.push(count === undefined ? row : {
      ...row, plannedPlantCount: count,
      ...(children ? { hasChildren: true, expanded: isOpen } : {}),
    });
    if (children && isOpen) result.push(...[...children].sort((left, right) => (
      direction * compareHierarchyNames(left.name, right.name) || left.plantingPlanId - right.plantingPlanId
    )));
  }
  return result;
}
