import { useCallback, useEffect, useRef, useState } from 'react';
import { isFocusLost } from './isFocusLost';

type FocusTarget = () => HTMLElement | null;

const CLOSING_DIALOG_POLL_MS = 50;
const CLOSING_DIALOG_MAX_POLLS = 20;

/** Whether the focus still sits in another dialog, as in a confirmation that is closing. */
function isInOtherDialog(target: HTMLElement): boolean {
  const dialog = document.activeElement?.closest('[role="dialog"], [role="alertdialog"]');
  return Boolean(dialog?.isConnected && !dialog.contains(target));
}

/**
 * Puts the keyboard focus on `target` once `busy` is over (a disabled button
 * cannot take it), unless the user has already moved on (#3391). Request it
 * together with the state change that removes or disables the focused control.
 */
export function useFocusAfterUpdate(busy: boolean): (target: FocusTarget) => void {
  const targetRef = useRef<FocusTarget | null>(null);
  const [, setPoll] = useState(0);
  const pollsRef = useRef(0);

  useEffect(() => {
    const target = targetRef.current;
    if (busy || !target) return undefined;
    const element = target();
    if (element && isInOtherDialog(element) && pollsRef.current < CLOSING_DIALOG_MAX_POLLS) {
      const timer = window.setTimeout(() => {
        pollsRef.current += 1;
        setPoll((value) => value + 1);
      }, CLOSING_DIALOG_POLL_MS);
      return () => window.clearTimeout(timer);
    }
    targetRef.current = null;
    if (isFocusLost()) element?.focus();
    return undefined;
  });

  return useCallback((target: FocusTarget) => {
    targetRef.current = target;
    pollsRef.current = 0;
  }, []);
}
