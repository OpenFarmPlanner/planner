import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useExpandedState } from '../components/hierarchy/hooks/useExpandedState';

describe('useExpandedState', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('toggles rows in expanded set', () => {
    const { result } = renderHook(() => useExpandedState());

    act(() => result.current.toggleExpand('field-1'));
    expect(result.current.expandedRows.has('field-1')).toBe(true);

    act(() => result.current.toggleExpand('field-1'));
    expect(result.current.expandedRows.has('field-1')).toBe(false);
  });

  it('ensures rows are expanded and can expand all', () => {
    const { result } = renderHook(() => useExpandedState());

    act(() => result.current.ensureExpanded('location-1'));
    expect(result.current.expandedRows.has('location-1')).toBe(true);

    act(() => result.current.expandAll(['field-1', 'field-2', 99]));
    expect(Array.from(result.current.expandedRows)).toEqual(['field-1', 'field-2', 99]);
  });

  it('hydrates expansion state from local storage when a storage key is provided', () => {
    window.localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.1', JSON.stringify(['location-1', 'field-3']));

    const { result } = renderHook(() => useExpandedState('fieldsBedsHierarchy.1'));

    expect(result.current.hasPersistedState).toBe(true);
    expect(Array.from(result.current.expandedRows)).toEqual(['location-1', 'field-3']);
  });

  it('does not write an empty entry on mount', () => {
    const { result } = renderHook(() => useExpandedState('fieldsBedsHierarchy.1'));

    expect(result.current.hasPersistedState).toBe(false);
    expect(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.1')).toBeNull();
  });

  it('treats an explicitly stored empty array as persisted state', () => {
    window.localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.1', JSON.stringify([]));

    const { result } = renderHook(() => useExpandedState('fieldsBedsHierarchy.1'));

    expect(result.current.hasPersistedState).toBe(true);
    expect(result.current.expandedRows.size).toBe(0);
  });

  it('persists expansion updates including collapsing the last row to local storage', () => {
    const { result } = renderHook(() => useExpandedState('fieldsBedsHierarchy.1'));

    act(() => result.current.ensureExpanded('location-2'));
    expect(
      JSON.parse(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.1') ?? 'null'),
    ).toEqual(['location-2']);

    act(() => result.current.toggleExpand('location-2'));
    expect(result.current.hasPersistedState).toBe(true);
    expect(
      JSON.parse(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.1') ?? 'null'),
    ).toEqual([]);
  });

  it('loads the new key on storageKey change without writing old rows to it', () => {
    window.localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.1', JSON.stringify(['location-1']));
    window.localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.2', JSON.stringify([]));

    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useExpandedState(key),
      { initialProps: { key: 'fieldsBedsHierarchy.1' } },
    );

    expect(Array.from(result.current.expandedRows)).toEqual(['location-1']);

    rerender({ key: 'fieldsBedsHierarchy.2' });
    expect(result.current.hasPersistedState).toBe(true);
    expect(Array.from(result.current.expandedRows)).toEqual([]);
    expect(
      JSON.parse(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.2') ?? 'null'),
    ).toEqual([]);

    rerender({ key: 'fieldsBedsHierarchy.3' });
    expect(result.current.hasPersistedState).toBe(false);
    expect(Array.from(result.current.expandedRows)).toEqual([]);
    expect(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.3')).toBeNull();
  });

  it('keeps transient search expansions out of local storage', () => {
    window.localStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy.1', JSON.stringify(['location-1']));
    const { result } = renderHook(() => useExpandedState('fieldsBedsHierarchy.1'));

    act(() => result.current.ensureExpanded('location-2', { transient: true }));
    expect(result.current.expandedRows.has('location-1')).toBe(true);
    expect(result.current.expandedRows.has('location-2')).toBe(true);
    expect(
      JSON.parse(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.1') ?? '[]'),
    ).toEqual(['location-1']);

    // Manual collapse of a transiently expanded row hides it without persisting it.
    act(() => result.current.toggleExpand('location-2'));
    expect(result.current.expandedRows.has('location-2')).toBe(false);
    expect(
      JSON.parse(window.localStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy.1') ?? '[]'),
    ).toEqual(['location-1']);

    // Clearing transient expansions restores only persisted rows.
    act(() => result.current.ensureExpanded('location-3', { transient: true }));
    act(() => result.current.clearTransientExpanded());
    expect(Array.from(result.current.expandedRows)).toEqual(['location-1']);
  });
});
