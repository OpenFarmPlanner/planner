import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dismissActionSnackbar,
  GLOBAL_SNACKBAR_EVENT,
  registerGlobalSnackbarHost,
  removeGlobalSnackbarAction,
  showGlobalSnackbar,
} from '../utils/globalSnackbar';

describe('showGlobalSnackbar', () => {
  afterEach(() => {
    // Drain any buffered snackbar between tests so state never leaks.
    const unregister = registerGlobalSnackbarHost(() => undefined);
    unregister();
  });

  it('dispatches the shared global snackbar event with the provided detail', () => {
    const listener = vi.fn();
    const onAction = vi.fn();
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, listener);

    showGlobalSnackbar({
      message: 'Saved',
      severity: 'success',
      actionLabel: 'Undo',
      onAction,
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
      message: 'Saved',
      severity: 'success',
      actionLabel: 'Undo',
      onAction,
    });

    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, listener);
  });

  it('delivers a snackbar dispatched before the host mounts exactly once', () => {
    const firstHost = vi.fn();
    const secondHost = vi.fn();
    showGlobalSnackbar({ message: 'Save failed', severity: 'error' });

    const unregisterFirst = registerGlobalSnackbarHost(firstHost);
    expect(firstHost).toHaveBeenCalledTimes(1);
    expect(firstHost).toHaveBeenCalledWith({ message: 'Save failed', severity: 'error' });

    const unregisterSecond = registerGlobalSnackbarHost(secondHost);
    expect(secondHost).not.toHaveBeenCalled();

    // Events fired while a host is registered are not buffered for future hosts.
    showGlobalSnackbar({ message: 'Live message', severity: 'info' });
    const thirdHost = vi.fn();
    const unregisterThird = registerGlobalSnackbarHost(thirdHost);
    expect(thirdHost).not.toHaveBeenCalled();

    unregisterThird();
    unregisterSecond();
    unregisterFirst();
  });

  it('strips the action from or dismisses a pending snackbar before the host mounts', () => {
    const onAction = vi.fn();
    showGlobalSnackbar({ message: 'Deleted', severity: 'success', actionLabel: 'Undo', onAction });
    removeGlobalSnackbarAction(onAction);

    const hostAfterRemove = vi.fn();
    const unregisterAfterRemove = registerGlobalSnackbarHost(hostAfterRemove);
    expect(hostAfterRemove).toHaveBeenCalledWith({
      message: 'Deleted',
      severity: 'success',
      actionLabel: undefined,
      onAction: undefined,
    });
    unregisterAfterRemove();

    showGlobalSnackbar({ message: 'Deleted again', severity: 'success', actionLabel: 'Undo', onAction });
    dismissActionSnackbar(onAction);

    const hostAfterDismiss = vi.fn();
    const unregisterAfterDismiss = registerGlobalSnackbarHost(hostAfterDismiss);
    expect(hostAfterDismiss).not.toHaveBeenCalled();
    unregisterAfterDismiss();
  });
});
