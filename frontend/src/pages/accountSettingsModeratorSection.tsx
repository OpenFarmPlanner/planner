import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { publicLibraryModeratorAPI, publicLibraryModeratorRequestAPI } from '../api/api';
import { extractApiErrorCode } from '../api/errors';
import type { PublicLibraryModeratorRequestMine } from '../api/types';
import { getAuthErrorMessage } from '../auth/authApi';
import { useAuth } from '../auth/useAuth';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { settingsFlatAlertSx, settingsSectionScrollMarginSx } from '../components/settings/settingsStyles';
import { wideStackedFieldSx } from '../components/forms/formLayout';
import { MODERATOR_ROLE_ANCHOR } from '../crop-library/moderatorRole';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import { useTranslation } from '../i18n';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { SectionAlerts } from './accountSettingsCards';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { actionButtonSx } from './accountSettingsForm';
import type { ModeratorRole } from './useModeratorRole';

type RoleAction = 'apply' | 'accept' | 'decline' | 'giveUp';

interface AccountSettingsModeratorSectionProps {
  status: PublicLibraryModeratorRequestMine;
  reload: () => Promise<void>;
  showApplication: ModeratorRole['showApplication'];
}

/**
 * The crop-library moderator role in the account settings: the application,
 * an admin's invitation and giving the role up (#2923).
 */
export function AccountSettingsModeratorSection({
  status, reload, showApplication,
}: AccountSettingsModeratorSectionProps) {
  const { t } = useTranslation('account');
  const { refreshUser } = useAuth();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const [motivation, setMotivation] = useState('');
  const [busy, setBusy] = useState<RoleAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [giveUpOpen, setGiveUpOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { hash, key } = useLocation();
  const initialKeyRef = useRef(key);

  const fields = useSubmitFieldErrors({
    motivation: motivation.trim() ? '' : t('moderatorRequest.motivationRequired'),
  });

  // A notification links here; a later click on it shows the current state.
  useEffect(() => {
    if (hash !== `#${MODERATOR_ROLE_ANCHOR}`) return undefined;
    if (key !== initialKeyRef.current) void reload();
    const frame = window.requestAnimationFrame(() => {
      headingRef.current?.scrollIntoView?.({ block: 'center' });
      headingRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hash, key, reload]);

  const showError = (actionError: unknown): void => {
    setError(extractApiErrorCode(actionError) === 'moderator_invitation_not_open'
      ? t('moderatorRequest.invitation.notOpen')
      : getAuthErrorMessage(actionError, t('errors.generic')));
  };

  const apply = async (): Promise<void> => {
    if (blockInGuestDemo() || !fields.validate()) return;
    setBusy('apply');
    setError(null);
    try {
      const response = await publicLibraryModeratorRequestAPI.create(motivation.trim());
      showGlobalSnackbar({ message: t('moderatorRequest.success'), severity: 'success' });
      setMotivation('');
      fields.reset();
      showApplication(response.data);
    } catch (applyError) {
      showError(applyError);
      await reload();
    } finally {
      setBusy(null);
    }
  };

  const changeRole = async (
    action: Exclude<RoleAction, 'apply'>,
    request: () => Promise<unknown>,
    successMessage: string,
  ): Promise<void> => {
    if (blockInGuestDemo()) return;
    setBusy(action);
    setError(null);
    try {
      await request();
      showGlobalSnackbar({ message: successMessage, severity: 'success' });
      await refreshUser();
    } catch (actionError) {
      showError(actionError);
    } finally {
      // Also after a refusal, which means the shown state is outdated.
      await reload();
      setBusy(null);
      // The button that was used is gone, so focus returns to the section.
      headingRef.current?.focus({ preventScroll: true });
    }
  };

  const invitation = status.invitation ?? null;
  const requestStatus = status.request?.status;

  const renderState = () => {
    if (status.is_moderator) {
      return (
        <Stack spacing={1.5}>
          <Alert severity="success" sx={settingsFlatAlertSx}>{t('moderatorRequest.alreadyModerator')}</Alert>
          {status.can_give_up ? (
            <Box>
              <Button
                variant="outlined"
                color="error"
                onClick={() => setGiveUpOpen(true)}
                disabled={busy !== null}
                sx={actionButtonSx}
              >
                {t('moderatorRequest.giveUp.action')}
              </Button>
            </Box>
          ) : null}
        </Stack>
      );
    }
    if (invitation) {
      return (
        <Stack spacing={1.5}>
          <Alert severity="info" sx={settingsFlatAlertSx}>{t('moderatorRequest.invitation.invited')}</Alert>
          <Typography variant="body2">{t('moderatorRequest.invitation.role')}</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button
              variant="contained"
              disabled={busy !== null}
              onClick={() => void changeRole(
                'accept',
                () => publicLibraryModeratorAPI.acceptInvitation(invitation.id),
                t('moderatorRequest.invitation.accepted'),
              )}
              sx={actionButtonSx}
            >
              {t('moderatorRequest.invitation.accept')}
            </Button>
            <Button
              variant="outlined"
              disabled={busy !== null}
              onClick={() => void changeRole(
                'decline',
                () => publicLibraryModeratorAPI.declineInvitation(invitation.id),
                t('moderatorRequest.invitation.declined'),
              )}
              sx={actionButtonSx}
            >
              {t('moderatorRequest.invitation.decline')}
            </Button>
          </Stack>
        </Stack>
      );
    }
    if (requestStatus === 'pending') {
      return <Alert severity="info" sx={settingsFlatAlertSx}>{t('moderatorRequest.pending')}</Alert>;
    }
    return (
      <Stack spacing={1.5}>
        {requestStatus === 'rejected' ? (
          <Alert severity="info" sx={settingsFlatAlertSx}>{t('moderatorRequest.rejectedHint')}</Alert>
        ) : null}
        <TextField
          label={t('moderatorRequest.motivationLabel')}
          inputRef={fields.inputRefFor('motivation')}
          error={Boolean(fields.messageFor('motivation'))}
          helperText={fields.messageFor('motivation') || undefined}
          value={motivation}
          onChange={(event) => setMotivation(event.target.value)}
          multiline
          minRows={3}
          maxRows={4}
          sx={[wideStackedFieldSx, settingsSectionScrollMarginSx]}
          slotProps={{ htmlInput: { maxLength: 2000 } }}
        />
        <Box>
          <Button
            variant="outlined"
            onClick={() => void apply()}
            disabled={busy !== null}
            startIcon={busy === 'apply' ? <CircularProgress size={16} color="inherit" /> : undefined}
            sx={actionButtonSx}
          >
            {busy === 'apply' ? t('moderatorRequest.sending') : t('moderatorRequest.submit')}
          </Button>
        </Box>
      </Stack>
    );
  };

  return (
    <Stack spacing={2} id={MODERATOR_ROLE_ANCHOR}>
      <Typography
        ref={headingRef}
        component="h3"
        variant="subtitle1"
        tabIndex={-1}
      >
        {t('moderatorRequest.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('moderatorRequest.description')}
      </Typography>
      <SectionAlerts error={error} />
      {renderState()}
      <ConfirmationDialog
        open={giveUpOpen}
        title={t('moderatorRequest.giveUp.title')}
        message={t('moderatorRequest.giveUp.message')}
        cancelLabel={t('cancel')}
        confirmLabel={t('moderatorRequest.giveUp.action')}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
        onCancel={() => setGiveUpOpen(false)}
        onConfirm={() => {
          setGiveUpOpen(false);
          void changeRole('giveUp', () => publicLibraryModeratorAPI.giveUp(), t('moderatorRequest.giveUp.done'));
        }}
      />
    </Stack>
  );
}
