import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Bed, Crop, Field, Location, PlantingPlan } from '../api/api';
import { useExpandedState } from '../components/hierarchy/hooks/useExpandedState';
import { useHierarchyLevelToggle } from '../components/hierarchy/hooks/useHierarchyLevelToggle';
import {
  getGanttStateStorageKey,
  getStoredGanttState,
  OCCUPANCY_TREE_AUTO_EXPAND_ALL_THRESHOLD,
  storeGanttState,
} from './ganttChartState';
import { useTranslation } from '../i18n';
import { filterOccupancyNodes } from './occupancyTaskGroups';
import { buildFieldOccupancyHierarchy, createGanttTaskLabels, type OccupancyHierarchyNode } from './ganttChartUtils';

interface UseOccupancyHierarchyFilterParams {
  locations: Location[];
  fields: Field[];
  beds: Bed[];
  plantingPlans: PlantingPlan[];
  crops: Crop[];
  activeProjectId: number | null;
  activeSeasonId?: number;
  searchText?: string;
}

/**
 * The in-memory choice about empty beds, tied to the project it was read for.
 * Hiding them applies to the season it was chosen in, showing them to all.
 */
interface OccupiedBedsChoice {
  key: string | null;
  value: boolean | undefined;
  seasonId?: number;
}

function readOccupiedBedsChoice(key: string | null): OccupiedBedsChoice {
  return { key, value: getStoredGanttState(key)?.onlyOccupiedBeds };
}

/**
 * Occupancy (Standort/Parzelle/Beet) tree state for the Gantt calendar's
 * occupancy view: the location/field/"only occupied beds" filters, the
 * persisted expand/collapse state (with a one-time default expansion), the
 * level toggle, and the derived hierarchy nodes / field options / active
 * filter count. A new filter or search temporarily opens the rows above its
 * matches. Search text stays in the page (it is shared with the seedling
 * view).
 */
export function useOccupancyHierarchyFilter({
  locations,
  fields,
  beds,
  plantingPlans,
  crops,
  activeProjectId,
  activeSeasonId,
  searchText = '',
}: UseOccupancyHierarchyFilterParams) {
  const { t } = useTranslation('ganttChart');
  const [occupancyLocationFilter, setOccupancyLocationFilter] = useState<number | 'all'>('all');
  const [occupancyFieldFilter, setOccupancyFieldFilter] = useState<number | 'all'>('all');
  const stateStorageKey = getGanttStateStorageKey(activeProjectId);
  const [occupiedBedsChoice, setOccupiedBedsChoice] = useState(() => readOccupiedBedsChoice(stateStorageKey));
  if (occupiedBedsChoice.key !== stateStorageKey) {
    setOccupiedBedsChoice(readOccupiedBedsChoice(stateStorageKey));
  }
  // An unplanned season opens with all beds available for inspection.
  const occupiedBedsPreference = occupiedBedsChoice.value && occupiedBedsChoice.seasonId !== activeSeasonId
    ? undefined : occupiedBedsChoice.value;
  const onlyOccupiedBeds = occupiedBedsPreference ?? (plantingPlans.length > 0);
  // Only unchecking is remembered; checking again returns to the default.
  const setOnlyOccupiedBeds = useCallback((checked: boolean) => {
    setOccupiedBedsChoice({ key: stateStorageKey, value: checked, seasonId: activeSeasonId });
    storeGanttState(stateStorageKey, { onlyOccupiedBeds: checked ? undefined : false });
  }, [activeSeasonId, stateStorageKey]);

  const occupancyTreeStorageKey = activeProjectId
    ? `occupancyTree.${activeProjectId}`
    : 'occupancyTree';
  const {
    expandedRows: expandedHierarchyIds,
    hasPersistedState: hasPersistedHierarchyExpansion,
    toggleExpand: toggleHierarchyExpand,
    ensureExpanded: ensureHierarchyExpanded,
    collapse: collapseHierarchy,
    expandAll: expandAllHierarchy,
    clearTransientExpanded,
  } = useExpandedState(occupancyTreeStorageKey);
  const hasInitiallyExpandedHierarchyRef = useRef<string | null>(null);

  const occupancyHierarchyNodes = useMemo<OccupancyHierarchyNode[]>(() => buildFieldOccupancyHierarchy({
    locations,
    fields,
    beds,
    plantingPlans,
    crops,
    labels: createGanttTaskLabels(t),
  }), [beds, crops, fields, locations, plantingPlans, t]);

  // Default expansion — once per project, until the user manually
  // expands/collapses something (which then persists via useExpandedState's
  // localStorage backing). For small farms (few locations/fields/beds
  // combined), fully expanding is more useful than hiding everything behind
  // a chevron. Once the tree grows past a size where that would get
  // unwieldy, fall back to locations-open/fields-collapsed so the view
  // stays scannable.
  // A layout effect, so it runs before the reveal below without a visible step.
  useLayoutEffect(() => {
    if (
      !hasPersistedHierarchyExpansion
      && hasInitiallyExpandedHierarchyRef.current !== occupancyTreeStorageKey
      && occupancyHierarchyNodes.length > 0
    ) {
      const canFullyExpand = occupancyHierarchyNodes.length <= OCCUPANCY_TREE_AUTO_EXPAND_ALL_THRESHOLD;
      const idsToExpand = occupancyHierarchyNodes
        .filter((node) => node.type === 'location' || (canFullyExpand && node.type === 'field'))
        .map((node) => node.id);
      expandAllHierarchy(idsToExpand);
      hasInitiallyExpandedHierarchyRef.current = occupancyTreeStorageKey;
    }
  }, [expandAllHierarchy, hasPersistedHierarchyExpansion, occupancyHierarchyNodes, occupancyTreeStorageKey]);

  // The rows a location/field filter or search leaves; null without one.
  const matchedNodes = useMemo(() => {
    const { prunedNodes, visibleIds } = filterOccupancyNodes({
      nodes: occupancyHierarchyNodes,
      onlyOccupiedBeds,
      searchText,
      locationFilter: occupancyLocationFilter,
      fieldFilter: occupancyFieldFilter,
    });
    return visibleIds ? prunedNodes.filter((node) => visibleIds.has(node.id)) : null;
  }, [occupancyFieldFilter, occupancyHierarchyNodes, occupancyLocationFilter, onlyOccupiedBeds, searchText]);
  const matchedParentKey = JSON.stringify(Array.from(new Set(
    (matchedNodes ?? []).flatMap((node) => (node.parentId != null ? [node.parentId] : [])),
  )));
  // Keyed by content, so reloading the same data does not reopen rows the user closed.
  const matchedParentIds = useMemo(() => JSON.parse(matchedParentKey) as string[], [matchedParentKey]);
  const isFiltering = matchedNodes !== null;
  const searchQuery = searchText.trim().toLowerCase();
  useLayoutEffect(() => {
    if (!isFiltering) {
      clearTransientExpanded();
      return;
    }
    matchedParentIds.forEach((id) => ensureHierarchyExpanded(id, { transient: true }));
    // A changed filter reveals its matches again, even with the same parents.
  }, [
    clearTransientExpanded, ensureHierarchyExpanded, isFiltering, matchedParentIds,
    occupancyFieldFilter, occupancyLocationFilter, occupancyTreeStorageKey, searchQuery,
  ]);

  // While filtering, a level step changes only the shown rows; `expandAll`
  // would replace the stored state of the hidden ones.
  const setShownExpansion = useCallback((openIds: (string | number)[]) => {
    const open = new Set(openIds);
    matchedParentIds.forEach((id) => {
      const isOpen = expandedHierarchyIds.has(id);
      if (open.has(id) && !isOpen) ensureHierarchyExpanded(id);
      if (!open.has(id) && isOpen) collapseHierarchy(id);
    });
  }, [collapseHierarchy, ensureHierarchyExpanded, expandedHierarchyIds, matchedParentIds]);
  const hierarchyLevelToggle = useHierarchyLevelToggle(
    matchedNodes ?? occupancyHierarchyNodes,
    expandedHierarchyIds,
    matchedNodes ? setShownExpansion : expandAllHierarchy,
  );

  const occupancyFieldOptions = useMemo(
    () => (occupancyLocationFilter === 'all'
      ? []
      : occupancyHierarchyNodes.filter(
        (node) => node.type === 'field' && node.locationId === occupancyLocationFilter,
      )),
    [occupancyHierarchyNodes, occupancyLocationFilter],
  );
  const activeHierarchyFilterCount = [
    occupancyLocationFilter !== 'all',
    occupancyFieldFilter !== 'all',
    onlyOccupiedBeds,
  ].filter(Boolean).length;
  const resetOccupancyHierarchyFilters = useCallback(() => {
    setOccupancyLocationFilter('all');
    setOccupancyFieldFilter('all');
    // Reset clears the view's filters; it does not change the remembered choice.
    setOccupiedBedsChoice({ key: stateStorageKey, value: false });
  }, [stateStorageKey]);

  return {
    occupancyHierarchyNodes,
    occupancyLocationFilter,
    setOccupancyLocationFilter,
    occupancyFieldFilter,
    setOccupancyFieldFilter,
    onlyOccupiedBeds,
    setOnlyOccupiedBeds,
    occupancyFieldOptions,
    activeHierarchyFilterCount,
    resetOccupancyHierarchyFilters,
    expandedHierarchyIds,
    toggleHierarchyExpand,
    hierarchyLevelToggle,
  };
}
