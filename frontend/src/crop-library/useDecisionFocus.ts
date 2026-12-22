import { useCallback, useEffect, useRef } from 'react';

/**
 * Keeps keyboard focus in place after a decision on a moderation list (#2935).
 *
 * A list marks its container with `data-decision-list`, its heading with
 * `data-decision-heading`, each row with `data-decision-row="<group>:<id>"`
 * and a row's main action with `data-decision-action`.
 */

const SETTLE_MS = 100;
const GIVE_UP_MS = 3000;
const OPEN_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';

type CaptureDecisionFocus = (list: string, rowKey: string) => () => void;

function isFocusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected || active.matches(':disabled');
}

function rowAction(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-decision-action]:not(:disabled)')
    ?? row.querySelector<HTMLElement>('button:not(:disabled)');
}

/**
 * Call the returned capture before a decision, while its row still exists, and
 * the function it returns once the decision is done. Focus then goes to the
 * same row if it stayed, else to the row that took its place, else to the
 * list's heading. It only moves focus that was lost, waits for dialogs to
 * close, and never scrolls.
 */
export function useDecisionFocus(): CaptureDecisionFocus {
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  return useCallback((list: string, rowKey: string) => {
    const findList = (): HTMLElement | null => document.querySelector(`[data-decision-list="${list}"]`);
    const group = rowKey.slice(0, rowKey.indexOf(':') + 1);
    const findRows = (container: HTMLElement): HTMLElement[] => (
      Array.from(container.querySelectorAll<HTMLElement>(`[data-decision-row^="${group}"]`))
    );
    const container = findList();
    const index = Math.max(
      container ? findRows(container).findIndex((row) => row.dataset.decisionRow === rowKey) : 0,
      0,
    );

    return (): void => {
      cleanupRef.current?.();
      let settleTimer: number | undefined;
      let giveUpTimer: number | undefined;
      const stop = (): void => cleanupRef.current?.();
      const finish = (): void => {
        // The dialog's own focus handling runs first; its removal wakes this again.
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) return;
        const current = findList();
        if (!isFocusLost() || !current || current.closest('[hidden]')) {
          stop();
          return;
        }
        const rows = findRows(current);
        const row = rows.find((item) => item.dataset.decisionRow === rowKey)
          ?? rows[Math.min(index, rows.length - 1)];
        const target = row ? rowAction(row) : current.querySelector<HTMLElement>('[data-decision-heading]');
        // Still disabled: the next change tries again.
        if (!target) return;
        target.focus({ preventScroll: true });
        stop();
      };
      const schedule = (): void => {
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(finish, SETTLE_MS);
      };
      const giveUp = (): void => {
        if (document.querySelector(OPEN_DIALOG_SELECTOR)) {
          giveUpTimer = window.setTimeout(giveUp, GIVE_UP_MS);
          return;
        }
        finish();
        stop();
      };
      const observer = new MutationObserver(schedule);
      observer.observe(document.body, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'],
      });
      giveUpTimer = window.setTimeout(giveUp, GIVE_UP_MS);
      cleanupRef.current = () => {
        observer.disconnect();
        window.clearTimeout(settleTimer);
        window.clearTimeout(giveUpTimer);
        cleanupRef.current = null;
      };
      schedule();
    };
  }, []);
}
