// Helpers that let a snackbar react to open modal dialogs: whether one is
// open, and how far a bottom-anchored snackbar has to rise so it does not
// cover the topmost dialog's action buttons (#2864).
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useTheme } from '@mui/material/styles';

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';
const DIALOG_ACTIONS_SELECTOR = '.MuiDialogActions-root';

const noopSubscribe = () => () => {};
const alwaysFalse = () => false;

function isOpenModalDialogElement(element: Element): boolean {
  const modalRoot = element.closest('.MuiModal-root');
  if (!modalRoot) {
    return true;
  }
  return !modalRoot.classList.contains('MuiModal-hidden') && modalRoot.getAttribute('aria-hidden') !== 'true';
}

function readOpenModalDialogs(): Element[] {
  if (typeof document === 'undefined') {
    return [];
  }
  return Array.from(document.querySelectorAll(DIALOG_SELECTOR)).filter(isOpenModalDialogElement);
}

function readHasOpenModalDialog(): boolean {
  return readOpenModalDialogs().length > 0;
}

function subscribeToModalDialogs(onChange: () => void): () => void {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'aria-hidden', 'role'],
  });
  return () => observer.disconnect();
}

export function useHasOpenModalDialog(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? subscribeToModalDialogs : noopSubscribe,
    enabled ? readHasOpenModalDialog : alwaysFalse,
    alwaysFalse,
  );
}

function hasLayoutBox(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/** The footer of the topmost open dialog; dialogs below it are behind its backdrop. */
function findTopmostDialogActions(): HTMLElement | null {
  const topmostDialog = readOpenModalDialogs().at(-1);
  if (!topmostDialog) {
    return null;
  }
  const actions = Array.from(topmostDialog.querySelectorAll<HTMLElement>(DIALOG_ACTIONS_SELECTOR))
    .filter(hasLayoutBox);
  return actions.at(-1) ?? null;
}

interface SnackbarBottomOffsetInput {
  actionsRect: Pick<DOMRect, 'top' | 'bottom'> | null;
  snackbarHeight: number;
  viewportHeight: number;
  /** Largest bottom offset MUI gives a bottom-anchored snackbar at any breakpoint. */
  defaultOffset: number;
  gap: number;
}

/**
 * Bottom offset in px that keeps a bottom-anchored snackbar just above the
 * dialog actions, or null when its default position already clears them.
 * The snackbar never rises above the viewport top.
 */
export function computeSnackbarBottomOffset({
  actionsRect,
  snackbarHeight,
  viewportHeight,
  defaultOffset,
  gap,
}: SnackbarBottomOffsetInput): number | null {
  if (!actionsRect) {
    return null;
  }
  const defaultSnackbarTop = viewportHeight - defaultOffset - snackbarHeight;
  if (actionsRect.bottom <= defaultSnackbarTop) {
    return null;
  }
  const clearOfActions = viewportHeight - actionsRect.top + gap;
  const highestOffset = Math.max(viewportHeight - snackbarHeight - gap, 0);
  return Math.min(clearOfActions, highestOffset);
}

/**
 * While `enabled`, measures the topmost open dialog's actions and returns the
 * bottom offset (px) that keeps the snackbar clear of them, or null to keep
 * the default position.
 */
export function useDialogActionsClearance(snackbarNode: HTMLElement | null, enabled: boolean): number | null {
  const theme = useTheme();
  const [offset, setOffset] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!enabled || !snackbarNode) {
      return undefined;
    }
    const gap = Number.parseFloat(theme.spacing(1));
    const defaultOffset = Number.parseFloat(theme.spacing(3));
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => schedule());
    let observedActions: HTMLElement | null = null;
    let frame = 0;

    const observeActions = (actions: HTMLElement | null) => {
      if (actions === observedActions || !resizeObserver) {
        return;
      }
      resizeObserver.disconnect();
      resizeObserver.observe(snackbarNode);
      if (actions) {
        resizeObserver.observe(actions);
        // A growing dialog paper moves its footer without resizing it.
        const paper = actions.closest('.MuiDialog-paper');
        if (paper) resizeObserver.observe(paper);
      }
      observedActions = actions;
    };

    const measure = () => {
      frame = 0;
      const actions = findTopmostDialogActions();
      observeActions(actions);
      setOffset(computeSnackbarBottomOffset({
        actionsRect: actions?.getBoundingClientRect() ?? null,
        snackbarHeight: snackbarNode.getBoundingClientRect().height,
        viewportHeight: window.innerHeight,
        defaultOffset,
        gap,
      }));
    };

    function schedule() {
      if (!frame) {
        frame = window.requestAnimationFrame(measure);
      }
    }

    resizeObserver?.observe(snackbarNode);
    const unsubscribe = subscribeToModalDialogs(schedule);
    window.addEventListener('resize', schedule);
    measure();

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      unsubscribe();
      window.removeEventListener('resize', schedule);
      resizeObserver?.disconnect();
    };
  }, [enabled, snackbarNode, theme]);

  return enabled ? offset : null;
}
