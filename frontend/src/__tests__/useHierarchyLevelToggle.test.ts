import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useHierarchyLevelToggle, useShownRowsExpansion } from '../components/hierarchy/hooks/useHierarchyLevelToggle';
import type { TreeRowNode } from '../components/hierarchy/utils/treeRows';

const threeLevelNodes: TreeRowNode[] = [
  { id: 'loc-1', parentId: null },
  { id: 'field-1', parentId: 'loc-1' },
  { id: 'bed-1', parentId: 'field-1' },
];

const twoLevelNodes: TreeRowNode[] = [
  { id: 'field-1', parentId: null },
  { id: 'bed-1', parentId: 'field-1' },
];

describe('useHierarchyLevelToggle', () => {
  it('reports 3 levels and allows expanding but not collapsing when nothing is expanded', () => {
    const { result } = renderHook(() => useHierarchyLevelToggle(threeLevelNodes, new Set(), vi.fn()));
    expect(result.current.levelCount).toBe(3);
    expect(result.current.canExpand).toBe(true);
    expect(result.current.canCollapse).toBe(false);
  });

  it('degrades to 2 levels for a tree without a location level', () => {
    const { result } = renderHook(() => useHierarchyLevelToggle(twoLevelNodes, new Set(), vi.fn()));
    expect(result.current.levelCount).toBe(2);
  });

  it('expandOneLevel() reveals exactly the next level', () => {
    const expandAll = vi.fn();
    const { result, rerender } = renderHook(
      ({ expandedIds }) => useHierarchyLevelToggle(threeLevelNodes, expandedIds, expandAll),
      { initialProps: { expandedIds: new Set<string | number>() } },
    );

    result.current.expandOneLevel();
    expect(expandAll).toHaveBeenCalledWith(['loc-1']);

    rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as string[]) });
    expect(result.current.canExpand).toBe(true);
    expect(result.current.canCollapse).toBe(true);

    result.current.expandOneLevel();
    expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'field-1']);

    rerender({ expandedIds: new Set(expandAll.mock.calls[1][0] as string[]) });
    expect(result.current.canExpand).toBe(false);
    expect(result.current.canCollapse).toBe(true);
  });

  it('collapseOneLevel() hides exactly the deepest visible level', () => {
    const expandAll = vi.fn();
    const fullyExpanded = new Set<string | number>(['loc-1', 'field-1']);
    const { result, rerender } = renderHook(
      ({ expandedIds }) => useHierarchyLevelToggle(threeLevelNodes, expandedIds, expandAll),
      { initialProps: { expandedIds: fullyExpanded } },
    );

    result.current.collapseOneLevel();
    expect(expandAll).toHaveBeenCalledWith(['loc-1']);

    rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as string[]) });
    expect(result.current.canCollapse).toBe(true);

    result.current.collapseOneLevel();
    expect(expandAll).toHaveBeenLastCalledWith([]);

    rerender({ expandedIds: new Set(expandAll.mock.calls[1][0] as string[]) });
    expect(result.current.canCollapse).toBe(false);
  });

  it('disables both toggles for an empty node list (no tree to control)', () => {
    const { result } = renderHook(() => useHierarchyLevelToggle([], new Set(), vi.fn()));
    expect(result.current.levelCount).toBe(1);
    expect(result.current.canExpand).toBe(false);
    expect(result.current.canCollapse).toBe(false);
  });

  describe('mixed expanded states', () => {
    const multiLocationNodes: TreeRowNode[] = [
      { id: 'loc-1', parentId: null },
      { id: 'field-1', parentId: 'loc-1' },
      { id: 'bed-1', parentId: 'field-1' },
      { id: 'loc-2', parentId: null },
      { id: 'field-2', parentId: 'loc-2' },
      { id: 'bed-2', parentId: 'field-2' },
    ];

    it('keeps collapse enabled after one location is collapsed and collapses the deepest open level first', () => {
      const expandAll = vi.fn();
      // Mirrors collapsing loc-1 from a fully expanded tree: field-1 remains in expandedIds as a hidden descendant.
      const initialExpanded = new Set<string | number>(['field-1', 'loc-2', 'field-2']);
      const { result, rerender } = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(multiLocationNodes, expandedIds, expandAll),
        { initialProps: { expandedIds: initialExpanded } },
      );

      expect(result.current.canCollapse).toBe(true);
      expect(result.current.canExpand).toBe(true);

      result.current.collapseOneLevel();
      expect(expandAll).toHaveBeenCalledWith(['loc-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as (string | number)[]) });
      expect(result.current.canCollapse).toBe(true);

      result.current.collapseOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith([]);

      rerender({ expandedIds: new Set(expandAll.mock.calls[1][0] as (string | number)[]) });
      expect(result.current.canCollapse).toBe(false);
      expect(result.current.canExpand).toBe(true);
    });

    it('opens the closed location on expand without closing deeper open rows in another location', () => {
      const expandAll = vi.fn();
      const initialExpanded = new Set<string | number>(['loc-2', 'field-2']);
      const { result, rerender } = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(multiLocationNodes, expandedIds, expandAll),
        { initialProps: { expandedIds: initialExpanded } },
      );

      expect(result.current.canExpand).toBe(true);
      expect(result.current.canCollapse).toBe(true);

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenCalledWith(['loc-1', 'loc-2', 'field-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as (string | number)[]) });
      expect(result.current.canExpand).toBe(true);

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'field-1', 'loc-2', 'field-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[1][0] as (string | number)[]) });
      expect(result.current.canExpand).toBe(false);
      expect(result.current.canCollapse).toBe(true);
    });

    it('opens a collapsed location by only one level even when a hidden child id remained in expandedIds', () => {
      const expandAll = vi.fn();
      const initialExpanded = new Set<string | number>(['field-1', 'loc-2', 'field-2']);
      const { result, rerender } = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(multiLocationNodes, expandedIds, expandAll),
        { initialProps: { expandedIds: initialExpanded } },
      );

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenCalledWith(['loc-1', 'loc-2', 'field-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as (string | number)[]) });
      expect(result.current.canExpand).toBe(true);

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'field-1', 'loc-2', 'field-2']);
    });

    it('steps down to all-collapsed and up to all-expanded across three branches at different depths', () => {
      const threeBranchNodes: TreeRowNode[] = [
        ...multiLocationNodes,
        { id: 'loc-3', parentId: null },
        { id: 'field-3', parentId: 'loc-3' },
        { id: 'bed-3', parentId: 'field-3' },
      ];
      // loc-1 closed, loc-2 open to fields, loc-3 open to beds.
      const mixedExpanded = new Set<string | number>(['loc-2', 'loc-3', 'field-3']);

      const collapseSpy = vi.fn();
      const collapseHook = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(threeBranchNodes, expandedIds, collapseSpy),
        { initialProps: { expandedIds: mixedExpanded } },
      );

      collapseHook.result.current.collapseOneLevel();
      expect(collapseSpy).toHaveBeenLastCalledWith(['loc-2', 'loc-3']);
      collapseHook.rerender({ expandedIds: new Set(collapseSpy.mock.calls[0][0] as (string | number)[]) });

      collapseHook.result.current.collapseOneLevel();
      expect(collapseSpy).toHaveBeenLastCalledWith([]);
      collapseHook.rerender({ expandedIds: new Set(collapseSpy.mock.calls[1][0] as (string | number)[]) });
      expect(collapseHook.result.current.canCollapse).toBe(false);

      const expandSpy = vi.fn();
      const expandHook = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(threeBranchNodes, expandedIds, expandSpy),
        { initialProps: { expandedIds: mixedExpanded } },
      );

      expandHook.result.current.expandOneLevel();
      expect(expandSpy).toHaveBeenLastCalledWith(['loc-1', 'loc-2', 'loc-3', 'field-3']);
      expandHook.rerender({ expandedIds: new Set(expandSpy.mock.calls[0][0] as (string | number)[]) });

      expandHook.result.current.expandOneLevel();
      expect(expandSpy).toHaveBeenLastCalledWith(['loc-1', 'field-1', 'loc-2', 'field-2', 'loc-3', 'field-3']);
      expandHook.rerender({ expandedIds: new Set(expandSpy.mock.calls[1][0] as (string | number)[]) });
      expect(expandHook.result.current.canExpand).toBe(false);
    });

    it('disables collapse when all root rows are collapsed even if hidden, leaf, or unrelated ids remain in expandedIds', () => {
      const expandAll = vi.fn();
      const staleExpanded = new Set<string | number>(['field-1', 'field-2', 'bed-1', 'other-project-loc']);
      const { result } = renderHook(
        () => useHierarchyLevelToggle(multiLocationNodes, staleExpanded, expandAll),
      );

      expect(result.current.canCollapse).toBe(false);
      expect(result.current.canExpand).toBe(true);

      result.current.collapseOneLevel();
      expect(expandAll).not.toHaveBeenCalled();

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenCalledWith(['loc-1', 'loc-2']);
    });

    it('handles asymmetric 4-level trees with numeric bed ids and leaf locations/fields', () => {
      const asymmetricNodes: TreeRowNode[] = [
        { id: 'loc-empty', parentId: null },
        { id: 'loc-1', parentId: null },
        { id: 'field-1', parentId: 'loc-1' },
        { id: 101, parentId: 'field-1' },
        { id: 'individual-plan-1', parentId: 101 },
        { id: 'loc-2', parentId: null },
        { id: 'field-2', parentId: 'loc-2' },
      ];
      const expandAll = vi.fn();
      // loc-1 open all the way to planting plans (depth 2), loc-2 closed.
      const { result, rerender } = renderHook(
        ({ expandedIds }) => useHierarchyLevelToggle(asymmetricNodes, expandedIds, expandAll),
        { initialProps: { expandedIds: new Set<string | number>(['loc-1', 'field-1', 101]) } },
      );

      expect(result.current.levelCount).toBe(4);
      expect(result.current.canExpand).toBe(true);
      expect(result.current.canCollapse).toBe(true);

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'field-1', 101, 'loc-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[0][0] as (string | number)[]) });
      expect(result.current.canExpand).toBe(false);

      result.current.expandOneLevel();
      expect(expandAll).toHaveBeenCalledTimes(1);

      result.current.collapseOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'field-1', 'loc-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[1][0] as (string | number)[]) });
      result.current.collapseOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith(['loc-1', 'loc-2']);

      rerender({ expandedIds: new Set(expandAll.mock.calls[2][0] as (string | number)[]) });
      result.current.collapseOneLevel();
      expect(expandAll).toHaveBeenLastCalledWith([]);

      rerender({ expandedIds: new Set(expandAll.mock.calls[3][0] as (string | number)[]) });
      expect(result.current.canCollapse).toBe(false);
    });
  });

  describe('rows hidden by a search or filter (#3465)', () => {
    const shownNodes: TreeRowNode[] = [
      { id: 'loc-1', parentId: null },
      { id: 'field-1', parentId: 'loc-1' },
      { id: 'bed-1', parentId: 'field-1' },
    ];

    const setup = (expandedIds: (string | number)[]) => {
      const ensureExpanded = vi.fn();
      const collapse = vi.fn();
      const { result } = renderHook(() => {
        const expanded = new Set(expandedIds);
        const setShown = useShownRowsExpansion(shownNodes, expanded, ensureExpanded, collapse);
        return useHierarchyLevelToggle(shownNodes, expanded, setShown);
      });
      return { toggle: result.current, ensureExpanded, collapse };
    };

    it('ignores open hidden rows when enabling the buttons', () => {
      const { toggle } = setup(['loc-2', 'field-2']);
      expect(toggle.canCollapse).toBe(false);
      expect(toggle.canExpand).toBe(true);
    });

    it('opens and closes shown rows only', () => {
      const { toggle, ensureExpanded, collapse } = setup(['loc-1', 'loc-2', 'field-2']);

      toggle.expandOneLevel();
      expect(ensureExpanded.mock.calls).toEqual([['field-1']]);
      expect(collapse).not.toHaveBeenCalled();

      toggle.collapseOneLevel();
      expect(collapse.mock.calls).toEqual([['loc-1']]);
    });
  });
});
