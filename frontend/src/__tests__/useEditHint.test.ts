import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useEditHint } from '../components/data-grid/useEditHint';
import { createHintHarness, emptyHints } from './helpers/accountHints';

const cell = () => document.createElement('div');

describe('inline table edit hint', () => {
  it('reports one display per visit with an idempotency receipt and a real anchor', async () => {
    const { Wrapper, write } = createHintHarness();
    const { result } = renderHook(useEditHint, { wrapper: Wrapper });
    const anchor = cell();
    await act(async () => result.current.requestHint(anchor));
    expect(result.current.anchorEl).toBe(anchor);
    expect(write).toHaveBeenCalledWith(7, 0, { event: 'shown', hint: 'table-edit', display_id: expect.any(String) });
    act(() => { result.current.close(); result.current.requestHint(cell()); });
    expect(result.current.open).toBe(false);
    expect(write).toHaveBeenCalledOnce();
  });

  it('shares the three-display cap across visits and starts counting again after reset', async () => {
    const seed = { ...emptyHints(), table_edit: { done: false, shown_count: 2 } };
    const { Wrapper, write, store } = createHintHarness(seed);
    const first = renderHook(useEditHint, { wrapper: Wrapper });
    await act(async () => first.result.current.requestHint(cell()));
    expect(first.result.current.open).toBe(true);
    first.unmount();
    const next = renderHook(useEditHint, { wrapper: Wrapper });
    act(() => next.result.current.requestHint(cell()));
    expect(next.result.current.open).toBe(false);
    await act(store.reset);
    await act(async () => next.result.current.requestHint(cell()));
    expect(next.result.current.open).toBe(true);
    expect(write).toHaveBeenLastCalledWith(7, 1, expect.objectContaining({ event: 'shown' }));
  });

  it.each(['dismiss', 'markEdited'] as const)('continues to retire after %s', async action => {
    const { Wrapper } = createHintHarness();
    const first = renderHook(useEditHint, { wrapper: Wrapper });
    await act(async () => first.result.current[action]());
    const second = renderHook(useEditHint, { wrapper: Wrapper });
    act(() => second.result.current.requestHint(cell()));
    expect(second.result.current.open).toBe(false);
  });
});
