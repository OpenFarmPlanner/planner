import { useCallback, useMemo } from 'react';
import {
  flattenTreeRows,
  getTreeLevelCount,
  type TreeRowNode,
} from '../utils/treeRows';

/**
 * `expandAll` for a level step while a search or filter hides rows: only the
 * parents of shown rows are opened or closed, so the hidden rows keep their
 * stored state.
 */
export function useShownRowsExpansion<T extends TreeRowNode>(
  shownNodes: readonly T[],
  expandedIds: ReadonlySet<string | number>,
  ensureExpanded: (id: string | number) => void,
  collapse: (id: string | number) => void,
): (openIds: (string | number)[]) => void {
  return useCallback((openIds: (string | number)[]) => {
    const open = new Set(openIds);
    new Set(shownNodes.map((node) => node.parentId)).forEach((id) => {
      if (id === null || id === undefined) return;
      const isOpen = expandedIds.has(id);
      if (open.has(id) && !isOpen) ensureExpanded(id);
      if (!open.has(id) && isOpen) collapse(id);
    });
  }, [collapse, ensureExpanded, expandedIds, shownNodes]);
}

interface VisibleExpandableRow {
  id: string | number;
  depth: number;
  isOpen: boolean;
}

/**
 * Backs the shared "expand one level" / "collapse one level" toolbar toggle
 * for hierarchical tree views. Domain-agnostic: works off any {id, parentId}
 * node list, so the same hook serves every Standort/Parzelle/Beet tree (and
 * any future tree) without duplicating the level-count / step logic per page.
 *
 * Inspects only visible expandable rows (via `flattenTreeRows`), so hidden
 * descendant ids left in `expandedIds` under a collapsed ancestor and
 * unrelated ids from other views/projects never skew button state:
 * - "−" closes the deepest level that is currently open anywhere.
 * - "+" opens the shallowest level that still has a closed row, keeping every
 *   already-open visible row expanded.
 * For even states (all branches at the same depth), both actions step through
 * the exact same uniform levels as before.
 */
export function useHierarchyLevelToggle<T extends TreeRowNode>(
  nodes: readonly T[],
  expandedIds: ReadonlySet<string | number>,
  expandAll: (ids: (string | number)[]) => void,
) {
  const levelCount = useMemo(() => getTreeLevelCount(nodes), [nodes]);

  const {
    visibleExpandable,
    deepestOpenDepth,
    shallowestClosedDepth,
  } = useMemo(() => {
    const expandable: VisibleExpandableRow[] = [];
    let maxOpen = -1;
    let minClosed = Number.POSITIVE_INFINITY;

    for (const row of flattenTreeRows(nodes, { expandedIds })) {
      if (!row.hasChildren) {
        continue;
      }
      const isOpen = expandedIds.has(row.node.id);
      expandable.push({ id: row.node.id, depth: row.depth, isOpen });
      if (isOpen) {
        if (row.depth > maxOpen) {
          maxOpen = row.depth;
        }
      } else if (row.depth < minClosed) {
        minClosed = row.depth;
      }
    }

    return {
      visibleExpandable: expandable,
      deepestOpenDepth: maxOpen,
      shallowestClosedDepth: minClosed,
    };
  }, [nodes, expandedIds]);

  const canExpand = shallowestClosedDepth < Number.POSITIVE_INFINITY;
  const canCollapse = deepestOpenDepth >= 0;

  const expandOneLevel = useCallback(() => {
    if (!canExpand) {
      return;
    }
    const nextIds = visibleExpandable
      .filter((row) => row.isOpen || row.depth === shallowestClosedDepth)
      .map((row) => row.id);
    expandAll(nextIds);
  }, [canExpand, expandAll, shallowestClosedDepth, visibleExpandable]);

  const collapseOneLevel = useCallback(() => {
    if (!canCollapse) {
      return;
    }
    const nextIds = visibleExpandable
      .filter((row) => row.isOpen && row.depth < deepestOpenDepth)
      .map((row) => row.id);
    expandAll(nextIds);
  }, [canCollapse, deepestOpenDepth, expandAll, visibleExpandable]);

  return {
    levelCount,
    canExpand,
    canCollapse,
    expandOneLevel,
    collapseOneLevel,
  };
}
