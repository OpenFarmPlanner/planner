import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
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

const noopSubscribe = () => () => {};
const alwaysFalse = () => false;

function isOpenModalDialogElement(element: Element): boolean {
  const modalRoot = element.closest('.MuiModal-root');
  if (!modalRoot) {
    return true;
  }
  return !modalRoot.classList.contains('MuiModal-hidden') && modalRoot.getAttribute('aria-hidden') !== 'true';
}

function readHasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
    .some(isOpenModalDialogElement);
}

function subscribeToModalDialogs(onChange: () => void): () => void {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'aria-hidden', 'role'],
  });
  return () => observer.disconnect();
}

function useHasOpenModalDialog(enabled: boolean): boolean {
  return useSyncExternalStore(
    enabled ? subscribeToModalDialogs : noopSubscribe,
    enabled ? readHasOpenModalDialog : alwaysFalse,
    alwaysFalse,
  );
}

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
  const hasOpenModalDialog = useHasOpenModalDialog(open && severity === 'error');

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

  const effectiveAutoHideDuration = autoHideDuration === undefined
    ? (severity === 'error' && hasOpenModalDialog ? null : DEFAULT_AUTO_HIDE_DURATION_MS)
    : autoHideDuration;

  const handleSnackbarClose: NonNullable<SnackbarProps['onClose']> = (_event, reason) => {
    if ((ignoreClickAway || severity === 'error') && reason === 'clickaway') return;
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
      >
        <Alert
          onClose={handleAlertClose}
          severity={severity}
          variant={variant}
          closeText={closeText}
          sx={mergedAlertSx}
          action={action}
        >
          {message}
        </Alert>
      </Snackbar>
    </Portal>
  );
}
