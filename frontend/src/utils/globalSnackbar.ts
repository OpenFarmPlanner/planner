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

export function showGlobalSnackbar(detail: GlobalSnackbarDetail): void {
  window.dispatchEvent(new CustomEvent<GlobalSnackbarDetail>(GLOBAL_SNACKBAR_EVENT, { detail }));
}

/** Withdraws this action if its snackbar is still open. The status message stays visible. */
export function removeGlobalSnackbarAction(action: GlobalSnackbarAction): void {
  window.dispatchEvent(new CustomEvent<GlobalSnackbarAction>(GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT, { detail: action }));
}

/** Dismisses only the snackbar originally shown for this action. */
export function dismissActionSnackbar(action: GlobalSnackbarAction): void {
  window.dispatchEvent(new CustomEvent<GlobalSnackbarAction>(GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT, { detail: action }));
}
