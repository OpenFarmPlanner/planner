import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Box, Button, ClickAwayListener, Popper, type SxProps, type Theme } from '@mui/material';
import { useTranslation } from '../../i18n';
import { ContextMenuHint } from './ContextMenuHint';
import { useGridTooltipScope } from './gridTooltipState';
import type { EditHintControls } from './useEditHint';
import type { LockedCellReasonControls } from './useLockedCellReason';

const EDIT_HINT_AUTO_HIDE_MS = 6000;
const ARROW_SIZE_PX = 16;

interface TableCellBubblePopperProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  onClickAway: () => void;
  message: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  action?: ReactNode;
  variant?: 'desktop' | 'touch' | 'info';
  ignorePointerAndViewport?: boolean;
  hintRole?: string | null;
  liveRegion?: boolean;
  wrapLiveRegion?: boolean;
  bubbleSx?: SxProps<Theme>;
  popperTestId?: string;
  popperRole?: string;
  popperRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Shared popper bubble presentation anchored to a table cell. Used by both
 * the retired onboarding EditHintPopper and the repeatable
 * LockedCellReasonPopper so both read as one family.
 */
function TableCellBubblePopper({
  open,
  anchorEl,
  onClickAway,
  message,
  onClose,
  closeLabel,
  action,
  variant = 'desktop',
  ignorePointerAndViewport = false,
  hintRole = 'note',
  liveRegion = false,
  wrapLiveRegion = true,
  bubbleSx,
  popperTestId,
  popperRole,
  popperRef,
}: TableCellBubblePopperProps) {
  const arrow = (
    <Box
      data-edit-hint-arrow=""
      aria-hidden="true"
      sx={{
        position: 'absolute',
        left: 0,
        width: ARROW_SIZE_PX,
        height: ARROW_SIZE_PX / 2,
        overflow: 'hidden',
        // A diamond whose diagonal equals the arrow width, centred on
        // the bubble's edge: its outer half is the triangle.
        '&::before': {
          content: '""',
          position: 'absolute',
          left: '50%',
          width: ARROW_SIZE_PX / Math.SQRT2,
          height: ARROW_SIZE_PX / Math.SQRT2,
          bgcolor: 'success.main',
          transform: 'translate(-50%, -50%) rotate(45deg)',
        },
      }}
    />
  );

  const hint = (
    <ContextMenuHint
      message={message}
      action={action}
      onClose={onClose}
      closeLabel={closeLabel}
      prominent
      variant={variant}
      ignorePointerAndViewport={ignorePointerAndViewport}
      role={hintRole}
      liveRegion={liveRegion}
      // Unlike the banner above the table, this one floats over cells,
      // so it needs an opaque surface and a lift.
      sx={{ bgcolor: 'background.paper', boxShadow: 3, ...bubbleSx }}
    />
  );

  return (
    <Popper
      open={open}
      anchorEl={anchorEl}
      role={popperRole}
      placement="bottom-start"
      modifiers={[
        { name: 'offset', options: { offset: [0, ARROW_SIZE_PX / 2 + 2] } },
        { name: 'flip', options: { fallbackPlacements: ['top-start'] } },
        { name: 'preventOverflow', options: { padding: 8 } },
        { name: 'arrow', options: { element: '[data-edit-hint-arrow]', padding: 12 } },
      ]}
      sx={{
        zIndex: (theme) => theme.zIndex.tooltip,
        maxWidth: 'calc(100vw - 16px)',
        '&[data-popper-placement^="bottom"] [data-edit-hint-arrow]': {
          top: -ARROW_SIZE_PX / 2,
          '&::before': { top: '100%' },
        },
        '&[data-popper-placement^="top"] [data-edit-hint-arrow]': {
          bottom: -ARROW_SIZE_PX / 2,
          '&::before': { top: 0 },
        },
      }}
    >
      <ClickAwayListener onClickAway={onClickAway}>
        <Box
          ref={popperRef}
          data-testid={popperTestId}
          role={wrapLiveRegion ? 'status' : undefined}
          aria-live={wrapLiveRegion ? 'polite' : undefined}
          sx={{ position: 'relative' }}
        >
          {arrow}
          {hint}
        </Box>
      </ClickAwayListener>
    </Popper>
  );
}

type EditHintPopperProps = Pick<EditHintControls, 'anchorEl' | 'close' | 'dismiss'>;

/**
 * The table edit hint, pointing at the cell the user just clicked. It looks
 * like the right-click tip above the tables (ContextMenuHint) so both tips
 * read as one family. It leaves on its own after a few seconds, on the next
 * click, on scrolling and on Escape; only the close button retires it.
 */
export function EditHintPopper({ anchorEl, close, dismiss }: EditHintPopperProps) {
  const { t } = useTranslation('common');
  const open = anchorEl !== null;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const timer = window.setTimeout(close, EDIT_HINT_AUTO_HIDE_MS);
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        close();
      }
    };
    // Capture: the grid scrolls inside its own container, not the window.
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [close, open]);

  return (
    <TableCellBubblePopper
      open={open}
      anchorEl={anchorEl}
      onClickAway={close}
      message={t('messages.tableEditHint')}
      onClose={dismiss}
      closeLabel={t('messages.tableEditHintDismiss')}
      variant="desktop"
      bubbleSx={{ whiteSpace: { xs: 'normal', sm: 'nowrap' } }}
    />
  );
}

type LockedCellReasonPopperProps = Pick<
  LockedCellReasonControls,
  'anchorEl' | 'reason' | 'action' | 'showSeq' | 'close' | 'closeAndRestoreFocus'
>;

/**
 * Repeatable bubble explaining why a locked table cell cannot be edited.
 * Shares `EditHintPopper`'s look and positioning but uses separate state so it
 * is never retired per account.
 *
 * - Closes on Escape (stopping propagation so an active row edit is never
 *   discarded) and restores focus to the locked cell.
 * - Closes on click outside.
 * - Without an action button, also closes after a few seconds and on scroll.
 * - With an action button, stays open until click outside or Escape, and Tab
 *   from the anchored cell moves directly to the action button.
 */
export function LockedCellReasonPopper({
  anchorEl,
  reason,
  action,
  showSeq,
  close,
  closeAndRestoreFocus,
}: LockedCellReasonPopperProps) {
  const { t } = useTranslation('common');
  const tooltipScope = useGridTooltipScope();
  const actionButtonRef = useRef<HTMLButtonElement | null>(null);
  const popperRef = useRef<HTMLDivElement | null>(null);
  const open = anchorEl !== null && Boolean(reason);
  const hasAction = Boolean(action);

  useLayoutEffect(() => {
    tooltipScope?.setReasonBubbleOpen(open);
    return () => {
      if (open) {
        tooltipScope?.setReasonBubbleOpen(false);
      }
    };
  }, [open, tooltipScope]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        return;
      }
      if (hasAction && event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        const button = actionButtonRef.current;
        if (!button) return;
        if (!event.shiftKey && event.target === anchorEl) {
          event.preventDefault();
          event.stopPropagation();
          button.focus({ preventScroll: true });
        } else if (event.shiftKey && event.target === button && anchorEl?.isConnected) {
          event.preventDefault();
          event.stopPropagation();
          anchorEl.focus({ preventScroll: true });
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    if (hasAction) {
      return () => {
        document.removeEventListener('keydown', handleKeyDown, true);
      };
    }

    const timer = window.setTimeout(close, EDIT_HINT_AUTO_HIDE_MS);
    document.addEventListener('scroll', close, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [anchorEl, close, closeAndRestoreFocus, hasAction, open, showSeq]);

  return (
    <TableCellBubblePopper
      open={open}
      anchorEl={anchorEl}
      onClickAway={close}
      message={reason}
      onClose={closeAndRestoreFocus}
      closeLabel={t('actions.close')}
      variant="info"
      ignorePointerAndViewport
      hintRole={null}
      liveRegion
      wrapLiveRegion={false}
      popperTestId="locked-cell-reason-bubble"
      popperRole="presentation"
      popperRef={popperRef}
      bubbleSx={{
        maxWidth: 'min(420px, calc(100vw - 16px))',
        whiteSpace: 'normal',
      }}
      action={action ? (
        <Button
          ref={actionButtonRef}
          size="small"
          variant="outlined"
          color="primary"
          onClick={() => {
            close();
            action.onClick();
          }}
          sx={{
            textTransform: 'none',
            fontWeight: 600,
            minHeight: { xs: 36, sm: 32 },
          }}
        >
          {action.label}
        </Button>
      ) : undefined}
    />
  );
}
