import { useCallback, useEffect, useRef } from 'react';

export const TRUST_SECTION_ATTRIBUTE = 'data-trust-section';
export const TRUST_MANAGE_USER_ATTRIBUTE = 'data-trust-manage-user';

const SETTLE_MS = 150;
const MAX_WAIT_MS = 3000;

interface FocusOrigin {
  element: HTMLElement;
  section: HTMLElement | null;
  userId: number;
}

function isUsable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !(element as HTMLButtonElement).disabled;
}

function pickTarget(origin: FocusOrigin): HTMLElement | null {
  if (isUsable(origin.element)) return origin.element;
  const section = origin.section;
  if (!section?.isConnected) return null;
  const sameContributor = section.querySelector(`[${TRUST_MANAGE_USER_ATTRIBUTE}="${origin.userId}"]`);
  if (isUsable(sameContributor)) return sameContributor;
  return section;
}

/**
 * Returns focus to the control that opened the contributor trust dialog once
 * the lists behind it have finished reloading (#2668). The lists swap their
 * rows for a spinner while refreshing, so the opener can be gone at close
 * time: focus then falls back to the same contributor's row, or the section.
 */
export function useTrustDialogFocus(): {
  rememberOrigin: (userId: number) => void;
  restoreFocus: () => void;
} {
  const originRef = useRef<FocusOrigin | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const rememberOrigin = useCallback((userId: number): void => {
    const active = document.activeElement;
    originRef.current = active instanceof HTMLElement && active !== document.body
      ? { element: active, section: active.closest<HTMLElement>(`[${TRUST_SECTION_ATTRIBUTE}]`), userId }
      : null;
  }, []);

  const restoreFocus = useCallback((): void => {
    const origin = originRef.current;
    originRef.current = null;
    cleanupRef.current?.();
    if (!origin) return;
    let settleTimer: number | undefined;
    const finish = (): void => {
      cleanupRef.current?.();
      const active = document.activeElement;
      // Respect a deliberate move by the user while the lists were reloading.
      if (active && active !== document.body && active.isConnected && !active.closest('[role="dialog"]')) return;
      pickTarget(origin)?.focus();
    };
    const schedule = (): void => {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(finish, SETTLE_MS);
    };
    const observer = new MutationObserver(schedule);
    const maxTimer = window.setTimeout(finish, MAX_WAIT_MS);
    cleanupRef.current = () => {
      observer.disconnect();
      window.clearTimeout(settleTimer);
      window.clearTimeout(maxTimer);
      cleanupRef.current = null;
    };
    observer.observe(origin.section ?? document.body, { childList: true, subtree: true });
    schedule();
  }, []);

  return { rememberOrigin, restoreFocus };
}
