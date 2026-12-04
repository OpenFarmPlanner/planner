import type { ReactNode } from 'react';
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

interface AlertSnackbarProps {
  open: boolean;
  message: ReactNode;
  severity: NonNullable<AlertProps['severity']>;
  onClose: () => void;
  ignoreClickAway?: boolean;
  autoHideDuration?: SnackbarProps['autoHideDuration'];
  anchorOrigin?: SnackbarProps['anchorOrigin'];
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
  autoHideDuration = 5000,
  anchorOrigin = DEFAULT_ANCHOR_ORIGIN,
  closeText,
  variant,
  action,
  snackbarSx,
  alertSx,
}: AlertSnackbarProps) {
  const handleSnackbarClose: NonNullable<SnackbarProps['onClose']> = (_event, reason) => {
    if (ignoreClickAway && reason === 'clickaway') return;
    onClose();
  };

  const handleAlertClose: NonNullable<AlertProps['onClose']> = () => {
    onClose();
  };
  const fullscreen = useFullscreenElement();

  return (
    // A fullscreen view (e.g. the Graphic) hides everything outside it, so show the message inside.
    <Portal container={fullscreen} disablePortal={!fullscreen}>
      <Snackbar
        open={open}
        autoHideDuration={autoHideDuration}
        onClose={handleSnackbarClose}
        anchorOrigin={anchorOrigin}
        sx={snackbarSx}
      >
        <Alert
          onClose={handleAlertClose}
          severity={severity}
          variant={variant}
          closeText={closeText}
          sx={alertSx}
          action={action}
        >
          {message}
        </Alert>
      </Snackbar>
    </Portal>
  );
}
