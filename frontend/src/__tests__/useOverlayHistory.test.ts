import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useOverlayHistory } from '../hooks/useOverlayHistory';

const ROUTER_STATE = { usr: null, key: 'replaced', idx: 0 };

function settleHistory(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
}

function currentUrl(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** Replaces the current entry the way React Router's `navigate(..., { replace: true })` does. */
function replaceLikeRouter(url: string): void {
  window.history.replaceState({ ...ROUTER_STATE }, '', url);
}

/** A dialog with a step that has its own entry, like the library import dialog. */
function renderNestedOverlays(onClose = vi.fn()) {
  return renderHook(({ open, step }: { open: boolean; step: boolean }) => {
    useOverlayHistory({ open, onClose, historyKey: 'dialog' });
    useOverlayHistory({ open: open && step, onClose, historyKey: 'step' });
  }, { initialProps: { open: true, step: true } });
}

describe('useOverlayHistory', () => {
  beforeEach(async () => {
    // Lets traversals queued by the previous test's cleanup finish first.
    await settleHistory();
    window.history.replaceState({ page: 'crops' }, '', '/app/crops');
  });

  it('pushes a transient entry while the overlay is open', () => {
    renderHook(() => useOverlayHistory({
      open: true,
      onClose: vi.fn(),
      historyKey: 'testOverlay',
    }));

    expect(window.history.state).toMatchObject({
      page: 'crops',
      testOverlay: expect.any(String),
    });
  });

  it('closes the overlay when the transient entry is popped', async () => {
    const onClose = vi.fn();

    renderHook(() => useOverlayHistory({
      open: true,
      onClose,
      historyKey: 'testOverlay',
    }));

    act(() => {
      window.history.back();
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('consumes the transient entry when the overlay closes programmatically', async () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    const { rerender } = renderHook(
      ({ open }) => useOverlayHistory({
        open,
        onClose: vi.fn(),
        historyKey: 'testOverlay',
      }),
      { initialProps: { open: true } },
    );

    rerender({ open: false });

    await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
    backSpy.mockRestore();
  });

  it('consumes its entry after the page replaced state and URL, keeping the latest ones', async () => {
    const onClose = vi.fn();
    const routerListener = vi.fn();
    window.addEventListener('popstate', routerListener);
    const { rerender } = renderHook(
      ({ open }) => useOverlayHistory({ open, onClose, historyKey: 'testOverlay' }),
      { initialProps: { open: true } },
    );

    replaceLikeRouter('/app/crops?cropId=9');
    expect(window.history.state).toMatchObject({ ...ROUTER_STATE, testOverlay: expect.any(String) });
    rerender({ open: false });

    await waitFor(() => expect(window.history.state).toEqual(ROUTER_STATE));
    expect(currentUrl()).toBe('/app/crops?cropId=9');
    // The router already shows that URL and must not see the intermediate step.
    expect(routerListener).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(Object.prototype.hasOwnProperty.call(window.history, 'replaceState')).toBe(false);
    window.removeEventListener('popstate', routerListener);
  });

  it('closes on Back after the page replaced the URL, returning to the earlier URL', async () => {
    const onClose = vi.fn();
    renderHook(() => useOverlayHistory({ open: true, onClose, historyKey: 'testOverlay' }));

    replaceLikeRouter('/app/crops?cropId=9');
    act(() => {
      window.history.back();
    });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(currentUrl()).toBe('/app/crops');
  });

  it('leaves nested overlays that close together in one traversal', async () => {
    const goSpy = vi.spyOn(window.history, 'go');
    const { rerender } = renderNestedOverlays();
    expect(window.history.state).toMatchObject({ dialog: expect.any(String), step: expect.any(String) });

    rerender({ open: false, step: false });

    await waitFor(() => expect(window.history.state).toEqual({ page: 'crops' }));
    expect(goSpy).toHaveBeenCalledWith(-2);
    goSpy.mockRestore();
  });

  it('unwinds a step and then its dialog after the page replaced the URL in the step', async () => {
    const onClose = vi.fn();
    const { rerender } = renderNestedOverlays(onClose);

    replaceLikeRouter('/app/crops?cropId=9');
    rerender({ open: true, step: false });

    await waitFor(() => expect(window.history.state).not.toHaveProperty('step'));
    expect(window.history.state).toMatchObject({ ...ROUTER_STATE, dialog: expect.any(String) });
    expect(currentUrl()).toBe('/app/crops?cropId=9');

    rerender({ open: false, step: false });

    await waitFor(() => expect(window.history.state).toEqual(ROUTER_STATE));
    expect(currentUrl()).toBe('/app/crops?cropId=9');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('steps through nested overlays on Back after the page replaced the URL in the step', async () => {
    const onClose = vi.fn();
    renderNestedOverlays(onClose);

    replaceLikeRouter('/app/crops?cropId=9');
    act(() => {
      window.history.back();
    });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(window.history.state).toMatchObject({ dialog: expect.any(String) });
    expect(window.history.state).not.toHaveProperty('step');

    act(() => {
      window.history.back();
    });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(window.history.state).toEqual({ page: 'crops' });
  });

  it('never steps back over an entry the page pushed on top of its own', async () => {
    const backSpy = vi.spyOn(window.history, 'back');
    const goSpy = vi.spyOn(window.history, 'go');
    const { rerender } = renderHook(
      ({ open }) => useOverlayHistory({ open, onClose: vi.fn(), historyKey: 'testOverlay' }),
      { initialProps: { open: true } },
    );

    window.history.pushState(window.history.state, '', '/app/crops/other');
    rerender({ open: false });
    await settleHistory();

    expect(backSpy).not.toHaveBeenCalled();
    expect(goSpy).not.toHaveBeenCalled();
    expect(currentUrl()).toBe('/app/crops/other');
    backSpy.mockRestore();
    goSpy.mockRestore();
  });
});
