export const GLOBAL_SNACKBAR_EVENT = 'ofp:show-snackbar';
export const GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT = 'ofp:remove-snackbar-action';
export const GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT = 'ofp:dismiss-action-snackbar';

export type GlobalSnackbarSeverity = 'success' | 'error' | 'info';
export type GlobalSnackbarAction = () => void | Promise<void>;

export interface GlobalSnackbarDetail {
  message: string;
  severity?: GlobalSnackbarSeverity;
  autoHideDuration?: number;
  actionLabel?: string;
  onAction?: GlobalSnackbarAction;
}

let pendingGlobalSnackbar: GlobalSnackbarDetail | null = null;
let globalSnackbarHostCount = 0;

/**
 * Registers the mounted snackbar host (RootLayout) and delivers any snackbar
 * that fired while the lazy shell was still loading.
 */
export function registerGlobalSnackbarHost(
  onPending: (detail: GlobalSnackbarDetail) => void,
): () => void {
  globalSnackbarHostCount += 1;
  const pending = pendingGlobalSnackbar;
  pendingGlobalSnackbar = null;
  if (pending) {
    onPending(pending);
  }
  return () => {
    globalSnackbarHostCount = Math.max(0, globalSnackbarHostCount - 1);
  };
}

export function showGlobalSnackbar(detail: GlobalSnackbarDetail): void {
  if (globalSnackbarHostCount === 0 && detail.message) {
    pendingGlobalSnackbar = detail;
  }
  window.dispatchEvent(new CustomEvent<GlobalSnackbarDetail>(GLOBAL_SNACKBAR_EVENT, { detail }));
}

/** Withdraws this action if its snackbar is still open. The status message stays visible. */
export function removeGlobalSnackbarAction(action: GlobalSnackbarAction): void {
  if (pendingGlobalSnackbar?.onAction === action) {
    pendingGlobalSnackbar = { ...pendingGlobalSnackbar, actionLabel: undefined, onAction: undefined };
  }
  window.dispatchEvent(new CustomEvent<GlobalSnackbarAction>(GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT, { detail: action }));
}

/** Dismisses only the snackbar originally shown for this action. */
export function dismissActionSnackbar(action: GlobalSnackbarAction): void {
  if (pendingGlobalSnackbar?.onAction === action) {
    pendingGlobalSnackbar = null;
  }
  window.dispatchEvent(new CustomEvent<GlobalSnackbarAction>(GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT, { detail: action }));
}
