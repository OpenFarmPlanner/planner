import { Box, Popper } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useCallback, useSyncExternalStore } from 'react';
import { useContextMenuOpenSnapshot } from '../contextMenu/contextMenuOpenState';

interface DateEditHintProps {
  id: string;
  /** The date field the hint hangs below; it shows while focus is inside it. */
  anchor: HTMLElement | null;
  text: string;
}

/** Whether DOM focus is inside `element`. A grid's logical cell focus survives a dialog on top. */
function useHasFocusWithin(element: HTMLElement | null): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    element?.addEventListener('focusin', onChange);
    element?.addEventListener('focusout', onChange);
    return () => {
      element?.removeEventListener('focusin', onChange);
      element?.removeEventListener('focusout', onChange);
    };
  }, [element]);
  return useSyncExternalStore(
    subscribe,
    () => Boolean(element?.contains(element.ownerDocument.activeElement)),
    () => false,
  );
}

/**
 * A passive note below a date input in a table row, which has no room for a
 * helper line: it floats over the grid without shifting it, takes no pointer
 * or keyboard input, and describes the input through `id`.
 */
export function DateEditHint({ id, anchor, text }: DateEditHintProps) {
  const focused = useHasFocusWithin(anchor);
  const { open: contextMenuOpen } = useContextMenuOpenSnapshot();
  return (
    <>
      <Box component="span" id={id} sx={visuallyHidden}>{text}</Box>
      <Popper
        open={focused && !contextMenuOpen}
        anchorEl={anchor}
        placement="bottom-start"
        role="presentation"
        aria-hidden="true"
        data-testid="date-edit-hint"
        modifiers={[{ name: 'offset', options: { offset: [0, 6] } }]}
        sx={{
          zIndex: (theme) => theme.zIndex.tooltip,
          pointerEvents: 'none',
          // Scrolled out of the grid with its field.
          '&[data-popper-reference-hidden]': { visibility: 'hidden' },
        }}
      >
        <Box
          sx={{
            bgcolor: 'navigation.tooltipBackground',
            color: 'primary.contrastText',
            typography: 'body2',
            fontSize: '0.8125rem',
            borderRadius: 1,
            maxWidth: 320,
            px: 1.5,
            py: 1,
          }}
        >
          {text}
        </Box>
      </Popper>
    </>
  );
}
