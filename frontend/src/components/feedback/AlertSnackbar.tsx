import { useEffect, useState, type ReactNode } from 'react';
import {
  Alert,
  Portal,
  Snackbar,
  type AlertProps,
  type SnackbarOrigin,
  type SnackbarProps,
  type SxProps,
  type Theme,
} from '@mui/material';
import { useFullscreenElement } from '../../hooks/useFullscreenElement';
import { useMaintenanceSaveRecovery } from '../../deployAnnouncement/useMaintenanceSaveRecovery';
import { useDialogActionsClearance, useHasOpenModalDialog } from './openDialogLayering';

const DEFAULT_ANCHOR_ORIGIN: SnackbarOrigin = {
  vertical: 'bottom',
  horizontal: 'center',
};

const DEFAULT_AUTO_HIDE_DURATION_MS = 5000;

const BASE_SNACKBAR_SX: SxProps<Theme> = {
  maxWidth: { sm: 'min(680px, calc(100vw - 32px))' },
};

const BASE_ALERT_SX: SxProps<Theme> = {
  maxWidth: '100%',
  '& .MuiAlert-message': {
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-line',
  },
};

interface AlertSnackbarProps {
  open: boolean;
  message: ReactNode;
  severity: NonNullable<AlertProps['severity']>;
  onClose: () => void;
  ignoreClickAway?: boolean;
  autoHideDuration?: SnackbarProps['autoHideDuration'];
  anchorOrigin?: SnackbarOrigin;
  closeText?: string;
  variant?: AlertProps['variant'];
  action?: AlertProps['action'];
  snackbarSx?: SxProps<Theme>;
  alertSx?: SxProps<Theme>;
}

export function AlertSnackbar({
  open,
  message,
  severity,
  onClose,
  ignoreClickAway = false,
  autoHideDuration,
  anchorOrigin = DEFAULT_ANCHOR_ORIGIN,
  closeText,
  variant,
  action,
  snackbarSx,
  alertSx,
}: AlertSnackbarProps) {
  const [snackbarNode, setSnackbarNode] = useState<HTMLDivElement | null>(null);
  const fullscreen = useFullscreenElement();
  // The node outlives `open` by the exit transition. Until it is gone, the snackbar
  // stays clear of the dialog's actions: a touch on one of them dismisses the
  // snackbar first, which would otherwise drop onto the button and take the click.
  const hasOpenModalDialog = useHasOpenModalDialog(open || snackbarNode !== null);
  // The snackbar is layered above open dialogs, so lift it clear of the
  // topmost dialog's actions instead of covering them.
  const dialogActionsClearance = useDialogActionsClearance(
    snackbarNode,
    hasOpenModalDialog && anchorOrigin.vertical === 'bottom',
  );

  // MUI's ModalManager sets aria-hidden="true" on document.body siblings whenever
  // a modal opens. Keep an open snackbar exposed to assistive technology since it
  // stays visually and interactively above open dialogs.
  useEffect(() => {
    if (!open || !snackbarNode) {
      return;
    }
    const clearAriaHidden = () => {
      if (snackbarNode.getAttribute('aria-hidden') === 'true') {
        snackbarNode.removeAttribute('aria-hidden');
      }
    };
    clearAriaHidden();
    const observer = new MutationObserver(clearAriaHidden);
    observer.observe(snackbarNode, {
      attributes: true,
      attributeFilter: ['aria-hidden'],
    });
    return () => observer.disconnect();
  }, [open, snackbarNode]);

  const recovery = useMaintenanceSaveRecovery(message);
  const displaySeverity = recovery.recovered ? 'info' : severity;
  const effectiveAutoHideDuration = autoHideDuration === undefined
    ? ((severity === 'error' && hasOpenModalDialog) || recovery.recovered ? null : DEFAULT_AUTO_HIDE_DURATION_MS)
    : autoHideDuration;

  const handleSnackbarClose: NonNullable<SnackbarProps['onClose']> = (_event, reason) => {
    if ((ignoreClickAway || displaySeverity === 'error') && reason === 'clickaway') return;
    onClose();
  };

  const handleAlertClose: NonNullable<AlertProps['onClose']> = () => {
    onClose();
  };

  const mergedSnackbarSx: SxProps<Theme> = snackbarSx
    ? [BASE_SNACKBAR_SX, ...(Array.isArray(snackbarSx) ? snackbarSx : [snackbarSx])]
    : BASE_SNACKBAR_SX;
  const mergedAlertSx: SxProps<Theme> = alertSx
    ? [BASE_ALERT_SX, ...(Array.isArray(alertSx) ? alertSx : [alertSx])]
    : BASE_ALERT_SX;

  return (
    // Portal into the fullscreen element (e.g. Graphic) or document.body so the
    // snackbar escapes RootLayout's isolated stacking context and #root's
    // aria-hidden while a Dialog is open.
    <Portal container={fullscreen}>
      <Snackbar
        ref={setSnackbarNode}
        open={open}
        autoHideDuration={effectiveAutoHideDuration}
        onClose={handleSnackbarClose}
        anchorOrigin={anchorOrigin}
        sx={mergedSnackbarSx}
        style={dialogActionsClearance === null ? undefined : { bottom: dialogActionsClearance }}
      >
        <Alert
          onClose={handleAlertClose}
          severity={displaySeverity}
          variant={variant}
          closeText={closeText}
          sx={mergedAlertSx}
          action={action}
        >
          {recovery.message}
        </Alert>
      </Snackbar>
    </Portal>
  );
}
