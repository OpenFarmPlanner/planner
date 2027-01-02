import { useEffect, useRef } from 'react';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import { Box, Button, Portal, Snackbar, Typography, type SnackbarOrigin } from '@mui/material';
import { useEventCallback } from '@mui/material/utils';

export const DELETE_UNDO_DURATION_MS = 10000;
const DEFAULT_ANCHOR_ORIGIN: SnackbarOrigin = { vertical: 'bottom', horizontal: 'center' };

interface DeleteUndoSnackbarProps {
  open: boolean;
  message: string;
  undoLabel: string;
  offsetIndex?: number;
  testId?: string;
  anchorOrigin?: SnackbarOrigin;
  autoHideDuration?: number;
  /**
   * Time (epoch ms) at which the offer ends. Replaces `autoHideDuration`; hover,
   * focus or a background window do not extend it.
   */
  expiresAt?: number;
  disabled?: boolean;
  /** Keeps the message inside a modal, so its focus trap reaches the Undo button. */
  disablePortal?: boolean;
  onClose: (reason?: string) => void;
  /** Called after `onClose` when focus was inside the message, so it can be moved. */
  onCloseWhileFocused?: () => void;
  onUndo: () => void;
}

export function DeleteUndoSnackbar({
  open,
  message,
  undoLabel,
  offsetIndex = 0,
  testId = 'delete-undo-snackbar',
  anchorOrigin = DEFAULT_ANCHOR_ORIGIN,
  autoHideDuration = DELETE_UNDO_DURATION_MS,
  expiresAt,
  disabled = false,
  disablePortal = false,
  onClose,
  onCloseWhileFocused,
  onUndo,
}: DeleteUndoSnackbarProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const close = useEventCallback((reason?: string) => {
    const hadFocus = contentRef.current?.contains(document.activeElement);
    onClose(reason);
    if (hadFocus) onCloseWhileFocused?.();
  });

  useEffect(() => {
    if (!open || expiresAt === undefined) return undefined;
    let timer: number | undefined;
    const closeWhenDue = (): void => {
      window.clearTimeout(timer);
      const remainingMs = expiresAt - Date.now();
      if (remainingMs > 0) timer = window.setTimeout(closeWhenDue, remainingMs);
      else close('timeout');
    };
    closeWhenDue();
    // A hidden or sleeping page delays timers, so the deadline is checked on return.
    window.addEventListener('focus', closeWhenDue);
    document.addEventListener('visibilitychange', closeWhenDue);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', closeWhenDue);
      document.removeEventListener('visibilitychange', closeWhenDue);
    };
  }, [open, expiresAt, close]);

  return (
    <Portal disablePortal={disablePortal}>
      <Snackbar
        open={open}
        autoHideDuration={expiresAt === undefined ? autoHideDuration : null}
        onClose={(_event, reason) => {
          if (reason === 'clickaway') {
            return;
          }
          close(reason);
        }}
        anchorOrigin={anchorOrigin}
        sx={anchorOrigin.vertical === 'top' ? { mt: offsetIndex * 7 } : { mb: offsetIndex * 7 }}
      >
        <Box
          ref={contentRef}
          role="status"
          aria-live="polite"
          data-testid={testId}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1.5,
            width: 'min(520px, calc(100vw - 32px))',
            px: { xs: 1.5, sm: 2 },
            py: 0.75,
            borderRadius: 2,
            border: '1px solid',
            borderColor: 'surface.surfaceSoftBorder',
            borderLeft: '4px solid',
            borderLeftColor: 'success.main',
            bgcolor: 'surface.surfaceBackground',
            color: 'text.primary',
            boxShadow: 6,
          }}
        >
          <CheckCircleOutlineIcon
            color="success"
            fontSize="small"
            aria-hidden="true"
            sx={{ flexShrink: 0 }}
          />
          <Typography
            component="span"
            sx={{
              flex: '1 1 auto',
              minWidth: 0,
              fontSize: '0.92rem',
              fontWeight: 600,
              lineHeight: 1.35,
              overflowWrap: 'break-word',
            }}
          >
            {message}
          </Typography>
          <Box
            aria-hidden="true"
            sx={{
              alignSelf: 'stretch',
              width: '1px',
              bgcolor: 'surface.surfaceSoftBorder',
              display: { xs: 'none', sm: 'block' },
            }}
          />
          {/* On phones a long label wraps instead of covering the message. */}
          <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, maxWidth: { xs: '50%', sm: 'none' } }}>
            <Button
              aria-label={`${undoLabel}: ${message}`}
              size="medium"
              variant="text"
              disabled={disabled}
              onClick={onUndo}
              sx={{
                minHeight: 44,
                minWidth: 44,
                py: 1,
                px: 1.5,
                fontWeight: 700,
                color: 'primary.main',
                textTransform: 'none',
                '&:hover': {
                  bgcolor: 'action.hover',
                },
                '&.Mui-focusVisible': {
                  outline: '2px solid',
                  outlineColor: 'primary.main',
                  outlineOffset: 2,
                },
              }}
            >
              {undoLabel}
            </Button>
          </Box>
        </Box>
      </Snackbar>
    </Portal>
  );
}
