/** Nothing usable holds the focus: its element is gone or disabled, or a dialog took it over. */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected
    || active.matches(':disabled, [role="dialog"], .MuiDialog-container');
}
