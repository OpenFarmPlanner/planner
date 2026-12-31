// Pure DOM-target helpers for EditableDataGrid's keyboard/pointer handling.
// Extracted from DataGrid.tsx; all functions only inspect the event target,
// they hold no grid state.
import type { GridRowId } from '@mui/x-data-grid';
import { closestContextMenuElement } from '../../utils/contextMenu';
import { isAnyContextMenuOpen } from '../contextMenu/contextMenuOpenState';

export const editModeEditorArrowKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * Controls and editor-owned portal surfaces that should not count as an outside
 * click committing/exiting an active inline row edit.
 */
export const GRID_VIEW_CONTROL_AND_PORTAL_SELECTOR = [
  '[data-grid-view-control]',
  '[role="listbox"]',
  '[role="menu"]',
  '.MuiAutocomplete-popper',
  '.MuiPopover-root',
  '.MuiPickersPopper-root',
  '.MuiDialog-root',
  '.MuiModal-root',
  '.MuiDataGrid-panel',
  '.MuiDataGrid-menu',
].join(', ');

export const DIALOG_INTERACTION_SELECTOR = '.MuiDialog-root, [role="dialog"], [role="alertdialog"]';

export const isGridViewControlTarget = (target: unknown): boolean => (
  target instanceof Element && target.closest('[data-grid-view-control]') !== null
);

export const isDialogInteractionTarget = (target: unknown): boolean => (
  target instanceof Element && target.closest(DIALOG_INTERACTION_SELECTOR) !== null
);

/**
 * A pointer/click event answering a dialog opened by a row's own save (a
 * choice, geometry preview, or validation) lands outside the row; like the
 * pointer guard, it is not a row exit.
 */
export const isDialogInteraction = (event: unknown): boolean => (
  isDialogInteractionTarget((event as { target?: unknown } | null)?.target)
);

const BLOCKING_ESCAPE_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog[open]',
  '[role="menu"]',
  '[role="listbox"]',
  '.MuiModal-root:not(.MuiModal-hidden)',
  '.MuiAutocomplete-popper',
  '.MuiPickersPopper-root',
  '.MuiDataGrid-panel',
  '.MuiDataGrid-menu',
].join(', ');

const EDITABLE_CONTROL_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
].join(', ');

const isVisibleElement = (element: Element): boolean => {
  if (
    element.classList.contains('MuiModal-hidden')
    || element.getAttribute('aria-hidden') === 'true'
    || element.hasAttribute('hidden')
    || element.closest('[aria-hidden="true"], [hidden], [inert]') !== null
  ) {
    return false;
  }
  if (element instanceof HTMLElement) {
    if (element.style.display === 'none' || element.style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
};

const hasOpenEscapeBlockingOverlay = (
  doc: Document,
  gridContainer: HTMLElement | null | undefined,
  activeTarget: Element | null,
): boolean => {
  if (isAnyContextMenuOpen()) {
    return true;
  }
  if (gridContainer?.closest('[aria-hidden="true"], [hidden], [inert]')) {
    return true;
  }
  if (activeTarget?.closest('[role="listbox"], [role="menu"], [aria-expanded="true"]')) {
    return true;
  }
  const overlays = doc.querySelectorAll(BLOCKING_ESCAPE_OVERLAY_SELECTOR);
  for (const overlay of overlays) {
    if (isVisibleElement(overlay)) {
      return true;
    }
  }
  return false;
};

const isInUnrelatedEditor = (
  element: Element | null,
  gridContainer: HTMLElement | null | undefined,
  editingRowKeys: ReadonlySet<string>,
): boolean => {
  if (!element) {
    return false;
  }
  if (element.closest('[data-grid-dedicated-editor]')) {
    return true;
  }
  const editable = element.closest(EDITABLE_CONTROL_SELECTOR);
  if (!editable) {
    return false;
  }
  if (!gridContainer || !gridContainer.contains(editable)) {
    return true;
  }
  const rowId = getRowIdFromElement(editable);
  return rowId === null || !editingRowKeys.has(String(rowId));
};

export interface ActiveRowEditEscapeContext {
  editingRowIds: readonly GridRowId[];
  gridContainer?: HTMLElement | null;
}

/**
 * Decides whether a bubbled `Escape` keydown should cancel the grid's active
 * row edit after focus has left the row (for example, after clicking blank
 * space). Yields first to any open menu, select, autocomplete/date-picker
 * popup, dialog, modal, or unrelated focused editor.
 */
export const shouldCancelActiveRowEditOnEscape = (
  event: KeyboardEvent,
  { editingRowIds, gridContainer }: ActiveRowEditEscapeContext,
): boolean => {
  if (
    editingRowIds.length === 0
    || event.defaultPrevented
    || event.key !== 'Escape'
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
    || event.isComposing
  ) {
    return false;
  }

  const doc = gridContainer?.ownerDocument ?? document;
  const targetElement = event.target instanceof Element ? event.target : null;
  const activeElement = doc.activeElement instanceof Element ? doc.activeElement : null;
  const focusElement = targetElement && targetElement !== doc.body && targetElement !== doc.documentElement
    ? targetElement
    : activeElement;

  if (hasOpenEscapeBlockingOverlay(doc, gridContainer, focusElement)) {
    return false;
  }

  const editingRowKeys = new Set(editingRowIds.map(String));
  if (isInUnrelatedEditor(focusElement, gridContainer, editingRowKeys)) {
    return false;
  }

  return true;
};

export const isComboboxInteractionTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  return Boolean(
    target.closest('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="menu"]'),
  );
};

export const isEnterSaveInputTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement && !isComboboxInteractionTarget(target);

export const getRowIdFromElement = (target: EventTarget | null): GridRowId | null => {
  const rowElement = closestContextMenuElement(target, '[role="row"][data-id]');
  return rowElement?.dataset.id ?? null;
};

const LISTBOX_POPUP_ROOT_SELECTOR = '.MuiModal-root, .MuiPopover-root, .MuiPopper-root';

/**
 * The element inside `container` whose listbox popup (a select's or
 * autocomplete's option list, rendered by MUI in a portal outside the grid)
 * contains the target, through its `aria-controls`. The target may be the
 * list itself or the popup's backdrop around it; null for anything else.
 */
export const findListboxPopupOpener = (target: EventTarget | null, container: Element): HTMLElement | null => {
  if (!(target instanceof Element)) {
    return null;
  }
  const popup = target.closest('[role="listbox"][id]') ?? target.closest(LISTBOX_POPUP_ROOT_SELECTOR);
  const listbox = popup?.matches('[role="listbox"][id]') ? popup : popup?.querySelector('[role="listbox"][id]');
  if (!listbox) {
    return null;
  }
  return Array.from(container.querySelectorAll<HTMLElement>('[aria-controls]')).find((opener) =>
    opener.getAttribute('aria-controls')?.split(/\s+/).includes(listbox.id),
  ) ?? null;
};
