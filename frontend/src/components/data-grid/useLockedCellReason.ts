import { useCallback, useRef, useState } from 'react';

export interface CellLockReasonAction {
  label: string;
  onClick: () => void;
}

export interface CellLockReason {
  reason: string;
  action?: CellLockReasonAction;
}

export interface LockedCellReasonControls {
  open: boolean;
  anchorEl: HTMLElement | null;
  reason: string | null;
  action: CellLockReasonAction | null;
  /** Incremented on each explicit edit attempt so non-action bubbles reset their auto-hide timer. */
  showSeq: number;
  show: (anchorEl: HTMLElement, detail: CellLockReason) => void;
  close: () => void;
  closeAndRestoreFocus: () => void;
}

interface LockedCellReasonState {
  anchorEl: HTMLElement;
  detail: CellLockReason;
  showSeq: number;
}

/**
 * Local, non-retired state for the bubble explaining why a locked table cell
 * cannot be edited. Unlike `useEditHint`, this is never persisted or retired
 * per account: every edit attempt on a locked cell shows its reason.
 */
export function useLockedCellReason(): LockedCellReasonControls {
  const [current, setCurrent] = useState<LockedCellReasonState | null>(null);
  const currentAnchorRef = useRef<HTMLElement | null>(null);
  const showSeqRef = useRef(0);

  const show = useCallback((anchorEl: HTMLElement, detail: CellLockReason) => {
    if (!detail.reason) {
      return;
    }
    currentAnchorRef.current = anchorEl;
    showSeqRef.current += 1;
    const showSeq = showSeqRef.current;
    setCurrent({ anchorEl, detail, showSeq });
  }, []);

  const close = useCallback(() => {
    currentAnchorRef.current = null;
    setCurrent(null);
  }, []);

  const closeAndRestoreFocus = useCallback(() => {
    const anchor = currentAnchorRef.current;
    currentAnchorRef.current = null;
    setCurrent(null);
    if (anchor?.isConnected) {
      anchor.focus({ preventScroll: true });
    }
  }, []);

  return {
    open: current !== null,
    anchorEl: current?.anchorEl ?? null,
    reason: current?.detail.reason ?? null,
    action: current?.detail.action ?? null,
    showSeq: current?.showSeq ?? 0,
    show,
    close,
    closeAndRestoreFocus,
  };
}
