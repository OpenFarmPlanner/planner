import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { registerOpenContextMenu } from '../components/contextMenu/contextMenuOpenState';
import { useContextMenuHint, useFirstUseHint } from '../components/data-grid/useContextMenuHint';
import { createHintHarness, emptyHints } from './helpers/accountHints';

const mouse = { isDesktop: true, isTouch: false, hasRows: true };
const touch = { isDesktop: false, isTouch: true, hasRows: true };

describe('contextual account hints', () => {
  it('retires one table lesson across all tables without moving the open menu anchor', async () => {
    const { Wrapper, record } = createHintHarness();
    const first = renderHook(() => useContextMenuHint(mouse), { wrapper: Wrapper });
    const next = renderHook(() => useContextMenuHint(mouse), { wrapper: Wrapper });
    const phone = renderHook(() => useContextMenuHint(touch), { wrapper: Wrapper });
    const graphic = renderHook(() => useContextMenuHint({ ...mouse, context: 'graphic' }), { wrapper: Wrapper });
    expect(first.result.current.showContextMenuHint).toBe(true);
    let release = () => {};
    await act(async () => {
      first.result.current.markContextMenuHintUsed();
      release = registerOpenContextMenu(Symbol());
    });
    expect(record).toHaveBeenCalledOnce();
    expect(first.result.current.showContextMenuHint).toBe(true);
    expect(next.result.current.showContextMenuHint).toBe(false);
    expect(phone.result.current.showTouchContextMenuHint).toBe(true);
    expect(graphic.result.current.showContextMenuHint).toBe(true);
    act(release);
    expect(first.result.current.showContextMenuHint).toBe(false);
  });

  it('dismisses immediately and preserves Graphic and optional planning as separate lessons', async () => {
    const { Wrapper, record, store } = createHintHarness();
    const table = renderHook(() => useContextMenuHint(touch), { wrapper: Wrapper });
    const graphic = renderHook(() => useContextMenuHint({ ...touch, context: 'graphic' }), { wrapper: Wrapper });
    const optional = renderHook(() => useFirstUseHint('graphic-optional-planning'), { wrapper: Wrapper });
    await act(async () => table.result.current.closeTouchContextMenuHint());
    expect(record).toHaveBeenCalledWith({ event: 'dismissed', hint: 'table-context-menu-touch' });
    expect(table.result.current.showTouchContextMenuHint).toBe(false);
    expect(graphic.result.current.showTouchContextMenuHint).toBe(true);
    const placement = renderHook(() => useFirstUseHint('graphic-plant-placement'), { wrapper: Wrapper });
    await act(async () => placement.result.current.markUsed());
    expect(placement.result.current.show).toBe(false);
    expect(optional.result.current.show).toBe(true);
    await act(async () => optional.result.current.close());
    expect(optional.result.current.show).toBe(false);
    expect(graphic.result.current.showTouchContextMenuHint).toBe(true);
    await act(store.reset);
    expect(table.result.current.showTouchContextMenuHint).toBe(true);
    expect(optional.result.current.show).toBe(true);
    expect(placement.result.current.show).toBe(true);
  });

  it('requires loaded account state, an appropriate pointer and an actionable view', () => {
    expect(renderHook(() => useContextMenuHint(mouse)).result.current.showContextMenuHint).toBe(false);
    const { Wrapper } = createHintHarness({ ...emptyHints(), retired: ['table-context-menu-touch'] });
    const { result, rerender } = renderHook(opts => useContextMenuHint(opts), {
      initialProps: { ...mouse, enabled: false, isLoading: true }, wrapper: Wrapper,
    });
    expect(result.current.showContextMenuHint).toBe(false);
    rerender({ ...mouse, hasRows: false, enabled: true, isLoading: false });
    expect(result.current.showContextMenuHint).toBe(false);
    rerender({ ...mouse, enabled: true, isLoading: false });
    expect(result.current.showContextMenuHint).toBe(true);
    rerender({ ...touch, enabled: true, isLoading: false });
    expect(result.current.showTouchContextMenuHint).toBe(false);
  });
});
