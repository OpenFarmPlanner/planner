// A prerendered page shows its search field before the app has loaded. The app
// then replaces the whole page, so the new field takes over what was typed.
let field: HTMLInputElement | null = null;
let hadFocus = false;

/** Call right before the first render replaces the prerendered page. */
export function rememberEarlySearchField(root: ParentNode): void {
  field = root.querySelector<HTMLInputElement>('input[type="search"]');
  hadFocus = field !== null && document.activeElement === field;
}

/** The text typed so far. The replaced field keeps it until `restoreEarlySearchFocus`. */
export function earlySearchText(): string {
  return field?.value ?? '';
}

/** Call once the new field is there. Moves the focus only if nothing else has it by now. */
export function restoreEarlySearchFocus(input: HTMLInputElement | null): void {
  if (hadFocus && input && document.activeElement === document.body) {
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }
  field = null;
  hadFocus = false;
}
