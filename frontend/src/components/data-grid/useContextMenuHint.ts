import { useCallback, useState } from 'react';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useAccountHints } from '../../auth/accountHintsContext';
import type { DismissibleAccountHint } from '../../auth/types';
import { useIsCoarsePointer } from '../../utils/contextMenu';
import {
  getContextMenuOpenSnapshot, useContextMenuOpenSnapshot,
} from '../contextMenu/contextMenuOpenState';

interface UseContextMenuHintOptions {
  context?: 'table' | 'graphic';
  enabled?: boolean;
  isDesktop?: boolean;
  isTouch?: boolean;
  isLoading?: boolean;
  hasRows?: boolean;
}

interface ShouldShowContextMenuHintOptions {
  isDesktop: boolean;
  isLoading: boolean;
  hasRows: boolean;
  hasDismissedHint: boolean;
}

export function shouldShowContextMenuHint({
  isDesktop, isLoading, hasRows, hasDismissedHint,
}: ShouldShowContextMenuHintOptions): boolean {
  return isDesktop && !isLoading && hasRows && !hasDismissedHint;
}

export function shouldShowTouchContextMenuHint({
  isTouch, isLoading, hasRows, hasDismissedHint,
}: Omit<ShouldShowContextMenuHintOptions, 'isDesktop'> & { isTouch: boolean }): boolean {
  return isTouch && !isLoading && hasRows && !hasDismissedHint;
}

function useContextLesson(hint: DismissibleAccountHint) {
  const account = useAccountHints();
  const menu = useContextMenuOpenSnapshot();
  const [hold, setHold] = useState<{ scope: string; openSequence: number } | null>(null);
  const ready = Boolean(account?.legacyReady);
  const retired = account?.state.retired.includes(hint) ?? false;
  const record = account?.record;
  const scope = `${account?.account}:${account?.state.generation}`;
  const keepAnchor = hold?.scope === scope && (
    menu.openSequence < hold.openSequence || (menu.open && menu.openSequence === hold.openSequence)
  );
  const markUsed = useCallback(() => {
    if (!ready || retired || !record) return;
    const current = getContextMenuOpenSnapshot();
    setHold({ scope, openSequence: current.openSequence + (current.open ? 0 : 1) });
    record({ event: 'used', hint });
  }, [hint, ready, record, retired, scope]);
  const close = useCallback(() => {
    setHold(null);
    if (ready && !retired) record?.({ event: 'dismissed', hint });
  }, [hint, ready, record, retired]);
  return { unavailable: !ready || (retired && !keepAnchor), markUsed, close };
}

/** Mouse and touch each share one table lesson. Graphic has its own gestures. */
export function useContextMenuHint({
  context = 'table', enabled = true, isDesktop, isTouch, isLoading = false, hasRows,
}: UseContextMenuHintOptions) {
  const desktop = useContextLesson(`${context}-context-menu-mouse`);
  const touch = useContextLesson(`${context}-context-menu-touch`);
  const isDesktopPointer = useMediaQuery('(pointer: fine) and (min-width:901px)');
  const isCoarsePointer = useIsCoarsePointer();
  const availableRows = hasRows ?? enabled;
  return {
    showContextMenuHint: enabled && shouldShowContextMenuHint({
      isDesktop: isDesktop ?? isDesktopPointer, isLoading, hasRows: availableRows, hasDismissedHint: desktop.unavailable,
    }),
    closeContextMenuHint: desktop.close,
    markContextMenuHintUsed: desktop.markUsed,
    showTouchContextMenuHint: enabled && shouldShowTouchContextMenuHint({
      isTouch: isTouch ?? isCoarsePointer, isLoading, hasRows: availableRows, hasDismissedHint: touch.unavailable,
    }),
    closeTouchContextMenuHint: touch.close,
    markTouchContextMenuHintUsed: touch.markUsed,
  };
}

export function useFirstUseHint(hint: 'graphic-optional-planning' | 'graphic-plant-placement', enabled = true) {
  const account = useAccountHints();
  const show = Boolean(enabled && account?.legacyReady && !account.state.retired.includes(hint));
  const ready = Boolean(account?.legacyReady && !account.state.retired.includes(hint));
  const record = account?.record;
  const markUsed = useCallback(() => { if (ready) record?.({ event: 'used', hint }); }, [hint, ready, record]);
  return { show, close: () => { if (show) record?.({ event: 'dismissed', hint }); }, markUsed };
}
