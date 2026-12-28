import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { installOverlayHistoryPopstateGuard } from '../hooks/overlayHistoryPopstate';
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
    const leaveDialogHistory = useOverlayHistory({ open, onClose, historyKey: 'dialog' });
    useOverlayHistory({ open: open && step, onClose, historyKey: 'step' });
    return leaveDialogHistory;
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

  it('restores a popped entry when the overlay refuses to close', async () => {
    const onClose = vi.fn().mockReturnValueOnce(false);
    renderHook(() => useOverlayHistory({ open: true, onClose, historyKey: 'testOverlay' }));
    const firstEntry = window.history.state.testOverlay;

    act(() => window.history.back());
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(window.history.state.testOverlay).toEqual(expect.any(String));
      expect(window.history.state.testOverlay).not.toBe(firstEntry);
    });

    act(() => window.history.back());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(window.history.state).not.toHaveProperty('testOverlay');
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

  it('closes on Back after the page replaced the URL, keeping the replaced URL and state', async () => {
    const onClose = vi.fn();
    const routerListener = vi.fn();
    window.addEventListener('popstate', routerListener);
    try {
      renderHook(() => useOverlayHistory({ open: true, onClose, historyKey: 'testOverlay' }));

      replaceLikeRouter('/app/crops?cropId=9');
      act(() => {
        window.history.back();
      });

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      expect(window.history.state).toEqual(ROUTER_STATE);
      expect(routerListener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('popstate', routerListener);
    }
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

  it('steps through nested overlays on Back after the page replaced the URL in the step, keeping it', async () => {
    const onClose = vi.fn();
    const routerListener = vi.fn();
    window.addEventListener('popstate', routerListener);
    try {
      renderNestedOverlays(onClose);

      replaceLikeRouter('/app/crops?cropId=9');
      act(() => {
        window.history.back();
      });

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      expect(window.history.state).toMatchObject({ ...ROUTER_STATE, dialog: expect.any(String) });
      expect(window.history.state).not.toHaveProperty('step');
      expect(routerListener).not.toHaveBeenCalled();

      act(() => {
        window.history.back();
      });

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      expect(window.history.state).toEqual(ROUTER_STATE);
      expect(routerListener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('popstate', routerListener);
    }
  });

  it('closes overlays without overwriting the target URL when Back jumps past baseUrl', async () => {
    const onClose = vi.fn();
    const routerListener = vi.fn();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    window.addEventListener('popstate', routerListener);
    try {
      renderNestedOverlays(onClose);

      replaceLikeRouter('/app/crops?cropId=9');
      act(() => {
        window.history.go(-3);
      });

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(currentUrl()).toBe('/app/suppliers');
      expect(window.history.state).toEqual({ page: 'suppliers' });
      expect(routerListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('popstate', routerListener);
    }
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

  it('leaves a dialog and the step stacked on it in one traversal before navigating away', async () => {
    const goSpy = vi.spyOn(window.history, 'go');
    const onClose = vi.fn();
    const seenBeforeNavigating: unknown[] = [];
    const navigateAway = vi.fn(() => {
      seenBeforeNavigating.push(window.history.state, currentUrl());
      window.history.pushState({ page: 'library' }, '', '/app/crop-library');
    });
    const { result, rerender } = renderNestedOverlays(onClose);

    act(() => {
      result.current(navigateAway);
    });
    rerender({ open: false, step: false });
    expect(navigateAway).not.toHaveBeenCalled();

    await waitFor(() => expect(navigateAway).toHaveBeenCalledTimes(1));
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-2);
    expect(seenBeforeNavigating).toEqual([{ page: 'crops' }, '/app/crops']);
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(currentUrl()).toBe('/app/crops'));
    expect(window.history.state).toEqual({ page: 'crops' });
    goSpy.mockRestore();
  });

  it('navigates from the latest URL after the page replaced it in the stacked step', async () => {
    const routerListener = vi.fn();
    const navigateAway = vi.fn(() => {
      window.history.pushState({ page: 'library' }, '', '/app/crop-library');
    });
    const { result, rerender } = renderNestedOverlays();
    replaceLikeRouter('/app/crops?cropId=9');
    window.addEventListener('popstate', routerListener);

    act(() => {
      result.current(navigateAway);
    });
    rerender({ open: false, step: false });

    await waitFor(() => expect(navigateAway).toHaveBeenCalledTimes(1));
    expect(routerListener).not.toHaveBeenCalled();
    window.removeEventListener('popstate', routerListener);

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(currentUrl()).toBe('/app/crops?cropId=9'));
    expect(window.history.state).toEqual(ROUTER_STATE);
  });

  it('runs the action at once when its overlay has no entry of its own', () => {
    const action = vi.fn();
    const { result } = renderHook(() => useOverlayHistory({
      open: true,
      onClose: vi.fn(),
      historyKey: 'testOverlay',
      enabled: false,
    }));

    result.current(action);

    expect(action).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual({ page: 'crops' });
  });

  it('intercepts carried state before a capture-phase router listener registered after boot', async () => {
    // Matches real browsers where `popstate` on `window` runs in AT_TARGET
    // registration order regardless of `{ capture: true }`.
    installOverlayHistoryPopstateGuard();
    const routerListener = vi.fn();
    window.addEventListener('popstate', routerListener, { capture: true });
    try {
      const { rerender } = renderHook(
        ({ open }) => useOverlayHistory({ open, onClose: vi.fn(), historyKey: 'testOverlay' }),
        { initialProps: { open: true } },
      );

      replaceLikeRouter('/app/crops?cropId=9');
      rerender({ open: false });

      await waitFor(() => expect(window.history.state).toEqual(ROUTER_STATE));
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      expect(routerListener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('popstate', routerListener, { capture: true });
    }
  });

  it('does not re-push a leftover entry when a pending render effect flushes during Back close (#3169)', async () => {
    const { createRoot } = await import('react-dom/client');
    const { createElement, useLayoutEffect, useState } = await import('react');
    installOverlayHistoryPopstateGuard();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let setTick!: (value: number) => void;
    let isOpen = true;
    const origPushState = window.history.pushState.bind(window.history);
    const pushedKeys: string[][] = [];
    const pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation((data, unused, url) => {
      pushedKeys.push(Object.keys((data ?? {}) as Record<string, unknown>));
      origPushState(data, unused, url);
    });

    const dispatchBrowserPopState = (state: Record<string, unknown>, url: string): void => {
      History.prototype.replaceState.call(window.history, state, '', url);
      const popEvent = new PopStateEvent('popstate', { state });
      const prevEventDescriptor = Object.getOwnPropertyDescriptor(window, 'event');
      Object.defineProperty(window, 'event', { value: popEvent, configurable: true });
      try {
        window.dispatchEvent(popEvent);
      } finally {
        if (prevEventDescriptor) Object.defineProperty(window, 'event', prevEventDescriptor);
        else delete (window as { event?: Event }).event;
      }
    };

    let fireBackOnCommit = false;
    function TestNestedDialog() {
      const [open, setOpen] = useState(true);
      const [step, updateStep] = useState(true);
      const [tick, updateTick] = useState(0);
      setTick = updateTick;
      isOpen = open;
      useLayoutEffect(() => {
        if (fireBackOnCommit && tick === 1) {
          fireBackOnCommit = false;
          // Emulate the second Back arriving after the `open=true` render
          // committed but before React's passive effects flushed. React 19
          // gives `popstate` DiscreteEventPriority, so `setOpen(false)`
          // schedules `processRootScheduleInMicrotask` before
          // `useOverlayHistory`'s `queueMicrotask` clears `closingFromHistoryRef`.
          dispatchBrowserPopState({ page: 'crops' }, '/app/crops');
        }
      }, [tick]);
      useOverlayHistory({
        open,
        onClose: () => setOpen(false),
        historyKey: 'dialog',
      });
      useOverlayHistory({
        open: open && step,
        onClose: () => updateStep(false),
        historyKey: 'step',
      });
      return createElement('div', { 'data-tick': tick }, String(open));
    }

    try {
      await act(async () => {
        root.render(createElement(TestNestedDialog));
      });
      expect(window.history.state).toMatchObject({
        dialog: expect.any(String),
        step: expect.any(String),
      });

      // Import replaces the URL while both entries are open, then first Back
      // returns to the dialog list carrying the replaced URL and state.
      replaceLikeRouter('/app/crops?cropId=9');
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => {
        expect(window.history.state).toMatchObject({ ...ROUTER_STATE, dialog: expect.any(String) });
        expect(window.history.state).not.toHaveProperty('step');
      });
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      const pushCountBeforeSecondBack = pushedKeys.length;

      const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
      try {
        fireBackOnCommit = true;
        setTick(1);
        await settleHistory();
      } finally {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
      }

      expect(isOpen).toBe(false);
      expect(currentUrl()).toBe('/app/crops?cropId=9');
      expect(window.history.state).toEqual(ROUTER_STATE);
      expect(window.history.state).not.toHaveProperty('dialog');
      expect(pushedKeys).toHaveLength(pushCountBeforeSecondBack);
    } finally {
      pushSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('bounces off a stale Forward entry after closing with Back so the next Back leaves the page (#2190)', async () => {
    installOverlayHistoryPopstateGuard();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    const onClose = vi.fn();
    const backSpy = vi.spyOn(window.history, 'back');
    try {
      const { rerender } = renderHook(
        ({ open }) => useOverlayHistory({ open, onClose, historyKey: 'testOverlay' }),
        { initialProps: { open: true } },
      );

      act(() => window.history.back());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      rerender({ open: false });
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });

      backSpy.mockClear();
      act(() => window.history.forward());
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });
      expect(window.history.state).not.toHaveProperty('testOverlay');
      expect(currentUrl()).toBe('/app/crops');
      expect(onClose).toHaveBeenCalledTimes(1);

      act(() => window.history.back());
      await waitFor(() => expect(currentUrl()).toBe('/app/suppliers'));
      expect(window.history.state).toEqual({ page: 'suppliers' });
    } finally {
      backSpy.mockRestore();
    }
  });

  it('bounces off stale nested overlay entries on Forward at both step and dialog levels (#2190)', async () => {
    installOverlayHistoryPopstateGuard();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    const onClose = vi.fn();
    const backSpy = vi.spyOn(window.history, 'back');
    try {
      const { rerender } = renderNestedOverlays(onClose);

      // Close step with Back, then press Forward: stays on the dialog entry.
      act(() => window.history.back());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      rerender({ open: true, step: false });
      await settleHistory();
      expect(window.history.state).toMatchObject({ page: 'crops', dialog: expect.any(String) });
      expect(window.history.state).not.toHaveProperty('step');

      backSpy.mockClear();
      act(() => window.history.forward());
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
      await settleHistory();
      expect(window.history.state).toMatchObject({ page: 'crops', dialog: expect.any(String) });
      expect(window.history.state).not.toHaveProperty('step');

      // Next Back closes the dialog; jumping Forward across both bounces back to Crops.
      act(() => window.history.back());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      rerender({ open: false, step: false });
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });

      backSpy.mockClear();
      act(() => window.history.go(2));
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(2));
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });
      expect(currentUrl()).toBe('/app/crops');

      act(() => window.history.back());
      await waitFor(() => expect(currentUrl()).toBe('/app/suppliers'));
      expect(window.history.state).toEqual({ page: 'suppliers' });
    } finally {
      backSpy.mockRestore();
    }
  });

  it('bounces off a stale Forward entry after replacing the URL and after programmatic close (#2190)', async () => {
    installOverlayHistoryPopstateGuard();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    const backSpy = vi.spyOn(window.history, 'back');
    try {
      const { rerender } = renderHook(
        ({ open }) => useOverlayHistory({ open, onClose: vi.fn(), historyKey: 'testOverlay' }),
        { initialProps: { open: true } },
      );

      replaceLikeRouter('/app/crops?cropId=9');
      rerender({ open: false });
      await waitFor(() => expect(window.history.state).toEqual(ROUTER_STATE));
      expect(currentUrl()).toBe('/app/crops?cropId=9');

      backSpy.mockClear();
      act(() => window.history.forward());
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
      await settleHistory();
      expect(window.history.state).toEqual(ROUTER_STATE);
      expect(currentUrl()).toBe('/app/crops?cropId=9');

      act(() => window.history.back());
      await waitFor(() => expect(currentUrl()).toBe('/app/suppliers'));
      expect(window.history.state).toEqual({ page: 'suppliers' });
    } finally {
      backSpy.mockRestore();
    }
  });

  it('bounces cleanly on Forward after refusing one Back and closing on the next (#2190)', async () => {
    installOverlayHistoryPopstateGuard();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    const onClose = vi.fn().mockReturnValueOnce(false);
    const backSpy = vi.spyOn(window.history, 'back');
    try {
      const { rerender } = renderHook(
        ({ open }) => useOverlayHistory({ open, onClose, historyKey: 'testOverlay' }),
        { initialProps: { open: true } },
      );

      act(() => window.history.back());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(window.history.state).toMatchObject({ page: 'crops', testOverlay: expect.any(String) });

      act(() => window.history.back());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      rerender({ open: false });
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });

      backSpy.mockClear();
      act(() => window.history.forward());
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
      await settleHistory();
      expect(window.history.state).toEqual({ page: 'crops' });

      act(() => window.history.back());
      await waitFor(() => expect(currentUrl()).toBe('/app/suppliers'));
    } finally {
      backSpy.mockRestore();
    }
  });

  it('does not bounce back past a stale overlay state copied onto a different URL (#2190)', async () => {
    installOverlayHistoryPopstateGuard();
    window.history.replaceState({ page: 'suppliers' }, '', '/app/suppliers');
    window.history.pushState({ page: 'crops' }, '', '/app/crops');
    const onClose = vi.fn();
    const { rerender } = renderHook(
      ({ open }) => useOverlayHistory({ open, onClose, historyKey: 'testOverlay' }),
      { initialProps: { open: true } },
    );

    window.history.pushState({ ...window.history.state }, '', '/app/crops/other');
    rerender({ open: false });
    await settleHistory();
    expect(currentUrl()).toBe('/app/crops/other');

    window.history.pushState({ page: 'fields' }, '', '/app/fields');
    act(() => window.history.back());
    await waitFor(() => expect(currentUrl()).toBe('/app/crops/other'));
    await settleHistory();
    expect(currentUrl()).toBe('/app/crops/other');
  });
});
