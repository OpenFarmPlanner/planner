import type { ReactNode, Ref } from 'react';
import { Alert, Box, Button } from '@mui/material';
import { useTranslation } from '../../i18n';
import { useMaintenanceSaveRecovery } from '../../deployAnnouncement/useMaintenanceSaveRecovery';

export interface GridEditErrorAlertProps {
  /** Optional DOM id so rejected edit cells can reference the message with `aria-describedby`. */
  id?: string;
  /** Optional ref to the rendered Alert element (used to focus its first action via keyboard Tab). */
  alertRef?: Ref<HTMLDivElement>;
  message: string;
  /** Existing error-specific action (e.g. LoadRetryButton or CropSpacingEditAction). */
  action?: ReactNode;
  /**
   * When provided, renders a compact "Discard changes" action alongside the
   * error message that cancels the active row edit just like Escape.
   */
  onDiscard?: () => void;
}

/**
 * Shared error banner for inline-editing data grids. Marks itself with
 * `data-grid-view-control` so clicking or tapping its actions never triggers
 * click-away autosave before the action runs.
 */
export function GridEditErrorAlert({
  id,
  alertRef,
  message,
  action,
  onDiscard,
}: GridEditErrorAlertProps) {
  const { t } = useTranslation('common');
  const recovery = useMaintenanceSaveRecovery(message);
  const hasActions = Boolean(action || onDiscard);

  return (
    <Alert
      ref={alertRef}
      id={id}
      severity={recovery.recovered ? 'info' : 'error'}
      data-grid-view-control=""
      sx={{
        mb: 2,
        alignItems: 'center',
        flexWrap: { xs: 'wrap', sm: 'nowrap' },
        '& .MuiAlert-message': {
          minWidth: 0,
          flex: '1 1 200px',
        },
        '& .MuiAlert-action': {
          alignItems: 'center',
          maxWidth: '100%',
          minWidth: 0,
          pt: 0,
          pl: { xs: 0, sm: 2 },
          mr: { xs: 0, sm: -0.5 },
          flexWrap: 'wrap',
          justifyContent: 'flex-end',
          gap: 0.5,
        },
      }}
      action={hasActions ? (
        <Box
          data-grid-view-control=""
          sx={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
            gap: 0.5,
            maxWidth: '100%',
            minWidth: 0,
          }}
        >
          {action}
          {onDiscard ? (
            <Button
              type="button"
              color="error"
              size="small"
              variant="outlined"
              data-grid-view-control=""
              data-testid="grid-edit-discard-changes"
              onClick={onDiscard}
              sx={{
                maxWidth: '100%',
                whiteSpace: { xs: 'normal', sm: 'nowrap' },
                textAlign: 'center',
                lineHeight: 1.25,
                minHeight: 32,
                px: 1.25,
                py: 0.5,
                '@media (pointer: coarse)': {
                  minHeight: 40,
                  px: 1.5,
                },
              }}
            >
              {t('common:actions.discardChanges')}
            </Button>
          ) : null}
        </Box>
      ) : undefined}
    >
      {recovery.message}
    </Alert>
  );
}
