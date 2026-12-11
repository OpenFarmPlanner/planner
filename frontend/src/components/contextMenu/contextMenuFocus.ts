import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

const contextMenuNavigationKeys = new Set([
  'ArrowDown',
  'ArrowUp',
  'Enter',
  'Escape',
  'Home',
  'End',
  'Tab',
]);

type FocusableMenuElement = HTMLElement & {
  disabled?: boolean;
};

type ContextMenuKeyboardEvent = KeyboardEvent | ReactKeyboardEvent;

const menuItemSelector = [
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
].join(',');

function isDisabledMenuItem(element: FocusableMenuElement): boolean {
  return element.disabled === true || element.getAttribute('aria-disabled') === 'true';
}

function getMenuItems(container: HTMLElement): FocusableMenuElement[] {
  return Array.from(
    container.querySelectorAll<FocusableMenuElement>(menuItemSelector),
  ).filter((item) => !isDisabledMenuItem(item));
}

function getMenuList(element: HTMLElement): HTMLElement {
  if (element.getAttribute('role') === 'menu') {
    return element;
  }

  return element.querySelector<HTMLElement>('[role="menu"]') ?? element;
}

function findOpenMenuList(): HTMLElement | null {
  const menuLists = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]'));
  return menuLists.find((menuList) => document.contains(menuList)) ?? null;
}

function stopKeyboardEvent(event: ContextMenuKeyboardEvent): void {
  event.stopPropagation();
  if ('nativeEvent' in event) {
    event.nativeEvent.stopPropagation();
    event.nativeEvent.stopImmediatePropagation?.();
    return;
  }

  event.stopImmediatePropagation();
}

/**
 * Whether the user last pressed a key or a pointer. A menu opened right after a pointer press (right-click,
 * long-press, click on a menu button) comes from the pointer; one opened after a key press (ContextMenu key,
 * Shift+F10, Enter on a menu button) from the keyboard. The browser's `:focus-visible` is no substitute: it
 * stays in its keyboard state when a right-click hits an element that already has focus (#2350).
 */
let lastInputWasPointer = false;

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', () => { lastInputWasPointer = false; }, true);
  document.addEventListener('pointerdown', () => { lastInputWasPointer = true; }, true);
}

export interface ContextMenuOpening {
  /** Whether the menu was opened with a pointer; the first entry gets focus only after a keyboard opening. */
  byPointer: boolean;
  /** Changes with every opening, so each opening renders a fresh menu. */
  key: number;
}

/**
 * Describes the current opening of a menu, fixed for as long as it stays open. Read on the render that opens
 * it, so MUI can focus the right target once: the first entry after a keyboard opening, the menu itself after
 * a pointer opening (#2350). Moving the focus later would make MUI's focus trap remember the menu instead of
 * the element it has to return the focus to on closing. A menu reopened while it is still fading out would
 * otherwise keep its previous instance, which focuses the entry that was active last.
 */
export function useContextMenuOpening(open: boolean): ContextMenuOpening {
  const [opening, setOpening] = useState({ open, byPointer: open && lastInputWasPointer, key: 0 });
  if (opening.open === open) return opening;
  const next = { open, byPointer: open && lastInputWasPointer, key: open ? opening.key + 1 : opening.key };
  setOpening(next);
  return next;
}

/**
 * Gives an opening menu its initial focus (#2350). After a keyboard opening the first enabled entry gets
 * visible focus. After a pointer opening the menu itself keeps focus, so no entry is preselected and the
 * first ArrowDown or ArrowUp picks the first or last entry. Focus already on an entry is kept.
 */
export function focusContextMenuStart(menuList: HTMLElement): void {
  const activeElement = document.activeElement;
  if (activeElement !== menuList && menuList.contains(activeElement)) return;
  if (lastInputWasPointer) {
    if (activeElement !== menuList) menuList.focus({ preventScroll: true });
    return;
  }
  (getMenuItems(menuList)[0] ?? menuList).focus({ preventScroll: true });
}

function focusMenuItem(items: FocusableMenuElement[], index: number): void {
  const item = items[index];
  if (item) {
    item.focus({ preventScroll: true });
  }
}

export function handleContextMenuKeyboardNavigation(
  event: ContextMenuKeyboardEvent,
  onClose?: () => void,
  menuListOverride?: HTMLElement | null,
): void {
  if (!contextMenuNavigationKeys.has(event.key)) {
    return;
  }

  const menuList = menuListOverride
    ?? (event.currentTarget instanceof HTMLElement
      ? getMenuList(event.currentTarget)
      : null);

  if (menuList && !document.contains(menuList)) {
    return;
  }

  if (
    menuList
    && event.target instanceof HTMLElement
    && menuList.contains(event.target)
    && event.target.closest('input, textarea, [contenteditable="true"]')
  ) {
    return;
  }

  const isEventInsideMenu = Boolean(
    menuList && event.target instanceof Node && menuList.contains(event.target),
  );

  let didFocusMenuFromOutside = false;
  const isMenuNavigationKey = event.key !== 'Escape' && event.key !== 'Tab';
  if (menuList && isMenuNavigationKey && !isEventInsideMenu) {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof Node) || !menuList.contains(activeElement)) {
      const firstMenuItem = getMenuItems(menuList)[0];
      (firstMenuItem ?? menuList).focus({ preventScroll: true });
      didFocusMenuFromOutside = true;
    }
  }

  const activeMenuList = menuList && document.contains(menuList)
    ? menuList
    : null;

  if (event.key === 'Escape') {
    stopKeyboardEvent(event);
    onClose?.();
    return;
  }

  if (event.key === 'Tab') {
    event.preventDefault();
    stopKeyboardEvent(event);
    onClose?.();
    return;
  }

  if (!activeMenuList) {
    stopKeyboardEvent(event);
    return;
  }

  activeMenuList.dataset.keyboardNavigation = 'true';
  const menuItems = getMenuItems(activeMenuList);
  if (menuItems.length === 0) {
    stopKeyboardEvent(event);
    return;
  }

  const activeElement = document.activeElement;
  const currentIndex = !didFocusMenuFromOutside && activeElement instanceof HTMLElement
    ? menuItems.findIndex((item) => item === activeElement || item.contains(activeElement))
    : -1;

  if (event.key === 'Enter') {
    stopKeyboardEvent(event);
    // MUI MenuItem has already dispatched a click for a handled Enter key.
    if (event.defaultPrevented) return;
    event.preventDefault();
    const activeItem = currentIndex >= 0 ? menuItems[currentIndex] : menuItems[0];
    activeItem.click();
    return;
  }

  event.preventDefault();
  stopKeyboardEvent(event);

  if (event.key === 'Home') {
    focusMenuItem(menuItems, 0);
    return;
  }

  if (event.key === 'End') {
    focusMenuItem(menuItems, menuItems.length - 1);
    return;
  }

  if (event.key === 'ArrowDown') {
    const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % menuItems.length : 0;
    focusMenuItem(menuItems, nextIndex);
    return;
  }

  if (event.key === 'ArrowUp') {
    const previousIndex = currentIndex >= 0
      ? (currentIndex - 1 + menuItems.length) % menuItems.length
      : menuItems.length - 1;
    focusMenuItem(menuItems, previousIndex);
  }
}

export function useContextMenuFocus(open: boolean, onClose?: () => void) {
  const menuListRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const focusFirstMenuItem = (): void => {
      const menuList = menuListRef.current ?? findOpenMenuList();
      if (!menuList) {
        return;
      }

      // Focus on the menu itself is the decided start of a pointer opening (#2350); keep it.
      if (!document.contains(menuList) || menuList.contains(document.activeElement)) {
        return;
      }

      focusContextMenuStart(menuList);
    };

    const animationFrame = window.requestAnimationFrame(focusFirstMenuItem);
    const immediateTimeout = window.setTimeout(focusFirstMenuItem, 0);
    const settleTimeout = window.setTimeout(focusFirstMenuItem, 40);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.clearTimeout(immediateTimeout);
      window.clearTimeout(settleTimeout);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleDocumentKeyDown = (event: KeyboardEvent): void => {
      const menu = menuListRef.current ?? findOpenMenuList();
      // Inside the menu, CustomContextMenu handles the event during capture.
      // Keep the grid fallback for keys pressed before focus reaches the portal.
      if (!menu || (event.target instanceof Node && menu.contains(event.target))) return;
      handleContextMenuKeyboardNavigation(event, onClose, menu);
    };

    document.addEventListener('keydown', handleDocumentKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown, true);
    };
  }, [onClose, open]);

  return menuListRef;
}

export function focusContextMenuOrigin(origin: HTMLElement | null): void {
  if (!origin || !document.contains(origin)) {
    return;
  }

  window.requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[role="dialog"]')) {
      return;
    }
    if (document.contains(origin)) {
      origin.focus({ preventScroll: true });
    }
  });
}
