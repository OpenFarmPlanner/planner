import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useCalendarSearchText } from '../pages/useCalendarSearchText';

const setup = (projectId: number | null = 1) => renderHook(
  ({ id }: { id: number | null }) => useCalendarSearchText(id),
  { initialProps: { id: projectId } },
);

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('useCalendarSearchText', () => {
  it('restores each view’s own text after leaving the page', () => {
    const first = setup();
    act(() => first.result.current.setOccupancySearchText('Mangold'));
    act(() => first.result.current.setSeedlingSearchText('Lauch'));
    first.unmount();

    const { result } = setup();

    expect(result.current.occupancySearchText).toBe('Mangold');
    expect(result.current.seedlingSearchText).toBe('Lauch');
    expect(window.localStorage.length).toBe(0);
  });

  it('starts empty in a new tab', () => {
    const first = setup();
    act(() => first.result.current.setOccupancySearchText('Mangold'));
    first.unmount();
    window.sessionStorage.clear();

    expect(setup().result.current.occupancySearchText).toBe('');
  });

  it('never shows one project’s search in another, not even for one render', () => {
    const committed: Array<[number, string]> = [];
    const { result, rerender } = renderHook(({ id }: { id: number }) => {
      const search = useCalendarSearchText(id);
      useLayoutEffect(() => { committed.push([id, search.occupancySearchText]); });
      return search;
    }, { initialProps: { id: 1 } });
    act(() => result.current.setOccupancySearchText('Mangold'));

    committed.length = 0;
    rerender({ id: 2 });

    expect(committed).toEqual([[2, '']]);
    rerender({ id: 1 });
    expect(result.current.occupancySearchText).toBe('Mangold');
  });

  it.each(['{broken', 'null', '{"occupancy":5}'])('ignores the unusable stored value %s', (raw) => {
    window.sessionStorage.setItem('calendarSearch.1', raw);

    expect(setup().result.current.occupancySearchText).toBe('');
  });
});
