import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useTaskDragHint } from '../components/tasks/useTaskDragHint';
import { createHintHarness } from './helpers/accountHints';

describe('useTaskDragHint', () => {
  it('persists successful movement and stays hidden across mounts until reset', async () => {
    const { Wrapper, write, store } = createHintHarness();
    const board = renderHook(useTaskDragHint, { wrapper: Wrapper });
    expect(board.result.current.visible).toBe(true);
    await act(async () => board.result.current.retire('moved'));
    expect(write).toHaveBeenCalledWith(7, 0, { hint: 'task-drag', event: 'used' });
    expect(board.result.current.visible).toBe(false);
    board.unmount();
    const later = renderHook(useTaskDragHint, { wrapper: Wrapper });
    expect(later.result.current.visible).toBe(false);
    await act(store.reset);
    expect(later.result.current.visible).toBe(true);
  });

  it('does not flash while the account state is unavailable', () => {
    expect(renderHook(useTaskDragHint).result.current.visible).toBe(false);
  });
});
