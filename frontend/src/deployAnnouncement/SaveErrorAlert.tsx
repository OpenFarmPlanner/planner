import { Alert, type AlertProps } from '@mui/material';
import { useMaintenanceSaveRecovery } from './useMaintenanceSaveRecovery';

/**
 * Drop-in replacement for `<Alert severity="error">{error}</Alert>` in forms
 * and dialogs. When the shown error is a deploy write-lock refusal and the
 * lock ends, it switches to a non-error info Alert reading "You can save now."
 */
export function SaveErrorAlert({ children, severity = 'error', ...rest }: AlertProps) {
  const { message, recovered } = useMaintenanceSaveRecovery(children);
  return (
    <Alert {...rest} severity={recovered ? 'info' : severity}>
      {message}
    </Alert>
  );
}
