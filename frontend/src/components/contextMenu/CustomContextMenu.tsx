import type { KeyboardEvent, KeyboardEventHandler, PointerEvent, ReactNode, Ref } from 'react';
import { Menu, type MenuProps } from '@mui/material';

import { handleContextMenuKeyboardNavigation, useContextMenuOpening } from './contextMenuFocus';

interface CustomContextMenuProps extends Omit<
  MenuProps,
  'anchorPosition' | 'anchorReference' | 'children' | 'hideBackdrop' | 'open' | 'slotProps' | 'sx'
> {
  open: boolean;
  mouseX?: number;
  mouseY?: number;
  anchorEl?: MenuProps['anchorEl'];
  listRef?: Ref<HTMLUListElement>;
  listLabel?: string;
  onListKeyDown?: KeyboardEventHandler<HTMLUListElement>;
  /**
   * Handle menu navigation before MUI's own roving-focus handler. Menus can
   * opt out to supply their own list keyboard behavior.
   */
  keyboardNavigation?: boolean;
  children: ReactNode;
}

export function CustomContextMenu({
  open,
  mouseX,
  mouseY,
  anchorEl,
  listRef,
  listLabel,
  onListKeyDown,
  keyboardNavigation = true,
  children,
  ...menuProps
}: CustomContextMenuProps) {
  const hasAnchorPosition = mouseX !== undefined && mouseY !== undefined;
  const { onClose } = menuProps;
  // After a pointer opening the menu itself takes the focus, so no entry is preselected (#2350).
  const opening = useContextMenuOpening(open);
  const navigate = (event: KeyboardEvent<Element>): void => {
    handleContextMenuKeyboardNavigation(event, onClose ? () => onClose({}, 'escapeKeyDown') : undefined);
  };

  return (
    <Menu
      key={opening.key}
      {...menuProps}
      {...(keyboardNavigation ? { autoFocus: open, disableAutoFocusItem: opening.byPointer, onKeyDownCapture: navigate } : {})}
      open={open}
      hideBackdrop
      sx={{ pointerEvents: 'none' }}
      slotProps={{
        paper: {
          className: 'ofp-custom-context-menu',
          sx: { pointerEvents: 'auto' },
        },
        list: {
          'aria-label': listLabel,
          // A closing menu leaves the focus alone; it returns to where the menu was opened.
          autoFocus: keyboardNavigation ? open : true,
          ref: listRef,
          onKeyDown: keyboardNavigation ? undefined : onListKeyDown,
          onPointerMove: keyboardNavigation ? (event: PointerEvent<HTMLUListElement>) => {
            if (event.pointerType === 'touch' || !(event.target instanceof Element)
              || event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
            const item = event.target.closest<HTMLElement>('[role^="menuitem"]');
            if (!item || item.matches(':disabled, [aria-disabled="true"]')) return;
            delete event.currentTarget.dataset.keyboardNavigation;
            if (document.activeElement !== item) item.focus({ preventScroll: true });
          } : undefined,
          sx: {
            '&[data-keyboard-navigation] .MuiMenuItem-root:hover:not(:focus-within):not(.Mui-selected)': {
              backgroundColor: 'transparent',
            },
          },
        },
      }}
      anchorEl={anchorEl}
      anchorReference={anchorEl ? 'anchorEl' : 'anchorPosition'}
      anchorPosition={hasAnchorPosition ? { top: mouseY, left: mouseX } : undefined}
    >
      {children}
    </Menu>
  );
}
