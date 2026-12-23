// Presentational building blocks for the account settings page: success/error
// alerts and the inline editor wrapper.

import {
  Alert,
  Button,
  CircularProgress,
  Collapse,
  Stack,
  type SxProps,
  type Theme,
} from '@mui/material';
import type { FormEvent, ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { settingsSectionScrollMarginSx } from '../components/settings/settingsStyles';
import { actionButtonSx, type SectionSubmit } from './accountSettingsForm';

export function SectionAlerts({ message, error }: { message?: string | null } & Pick<SectionSubmit, 'error'>) {
  return (
    <>
      {message ? <Alert severity="success">{message}</Alert> : null}
      {error ? <Alert severity="error">{error}</Alert> : null}
    </>
  );
}

interface InlineEditorProps {
  open: boolean;
  saveLabel: ReactNode;
  onSave: () => void;
  onCancel: () => void;
  submitting: boolean;
  sx?: SxProps<Theme>;
  children: ReactNode;
}

export function InlineEditor({ open, saveLabel, onSave, onCancel, submitting, sx, children }: InlineEditorProps) {
  const { t } = useTranslation(['account', 'common']);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    onSave();
  };

  return (
    <Collapse in={open} unmountOnExit>
      <Stack component="form" noValidate spacing={2} onSubmit={handleSubmit}
        sx={[{ '& .MuiFormControl-root': settingsSectionScrollMarginSx }, ...(Array.isArray(sx) ? sx : [sx])]}>
        {children}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <DisabledActionTooltip title={submitting ? t('common:disabledReasons.busy') : ''}>
            <Button type="submit" variant="contained" disabled={submitting} sx={actionButtonSx}
              startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : undefined}>
              {saveLabel}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={submitting ? t('common:disabledReasons.busy') : ''}>
            <Button type="button" variant="text" onClick={onCancel} disabled={submitting} sx={actionButtonSx}>
              {t('cancel')}
            </Button>
          </DisabledActionTooltip>
        </Stack>
      </Stack>
    </Collapse>
  );
}
