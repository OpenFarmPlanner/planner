import { useMemo } from "react";
import type { Bed, Field, Location } from "../../../api/api";
import {
  buildHierarchyIndex,
  buildHierarchyRowsFromIndex,
  DEFAULT_HIERARCHY_SORT_CONFIG,
  type HierarchySortConfig,
} from "../utils/hierarchyUtils";
import type { HierarchyRow } from "../utils/types";
import { EMPTY_PLANTING_PLAN_HIERARCHY, projectPlantingPlanHierarchyRows } from '../utils/plantingPlanHierarchyRows';

export type MobileHierarchyRow = HierarchyRow & { childCount: number };

/**
 * Builds the flat, indentation-aware row list the mobile list view renders,
 * reusing the same `buildHierarchyIndex`/`buildHierarchyRowsFromIndex` pair
 * desktop's `FieldsBedsHierarchy.tsx` uses, plus a `childCount` per row for
 * the "N Parzellen"/"N Beete" secondary-line text.
 */
export function useMobileHierarchyRows(
  locations: Location[],
  fields: Field[],
  beds: Bed[],
  hierarchySortConfig: HierarchySortConfig | undefined,
  expandedRows: Set<string | number>,
  individual = EMPTY_PLANTING_PLAN_HIERARCHY,
): MobileHierarchyRow[] {
  const hierarchyIndex = useMemo(
    () => buildHierarchyIndex(locations, fields, beds, hierarchySortConfig ?? DEFAULT_HIERARCHY_SORT_CONFIG),
    [locations, fields, beds, hierarchySortConfig],
  );

  return useMemo(() => {
    const rows = projectPlantingPlanHierarchyRows(buildHierarchyRowsFromIndex(hierarchyIndex, expandedRows),
      individual, expandedRows, hierarchySortConfig);
    return rows.map((row): MobileHierarchyRow => {
      let childCount = 0;
      if (row.type === "location" && typeof row.locationId === "number") {
        childCount = hierarchyIndex.fieldsByLocation.get(row.locationId)?.length ?? 0;
      } else if (row.type === "field" && typeof row.fieldId === "number") {
        childCount = hierarchyIndex.bedsByField.get(row.fieldId)?.length ?? 0;
      }
      return { ...row, childCount };
    });
  }, [hierarchyIndex, expandedRows, individual, hierarchySortConfig]);
}
