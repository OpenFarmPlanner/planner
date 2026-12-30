import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { Alert, Box, Button, Stack, TextField, Typography } from '@mui/material';
import { publicLibraryModeratorAPI, publicLibraryModeratorRequestAPI } from '../api/api';
import { extractApiErrorCode } from '../api/errors';
import type { PublicLibraryModeratorRequestMine } from '../api/types';
import { getAuthErrorMessage } from '../auth/authApi';
import { useAuth } from '../auth/useAuth';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { wideStackedFieldSx } from '../components/forms/formLayout';
import { settingsFlatAlertSx, settingsSectionScrollMarginSx } from '../components/settings/settingsStyles';
import { MODERATOR_ROLE_ANCHOR } from '../crop-library/moderatorRole';
import { ModeratorTeamFields } from '../crop-library/components/ModeratorTeamFields';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import { useTranslation } from '../i18n';
import { normalizeLanguageTag } from '../i18n/languages';
import { ManualChapterLink } from '../manual/ManualChapterLink';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { SectionAlerts } from './accountSettingsCards';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { actionButtonSx } from './accountSettingsForm';
import type { ModeratorRole } from './useModeratorRole';

type RoleAction = 'apply' | 'accept' | 'decline' | 'giveUp' | 'saveProfile';

interface AccountSettingsModeratorSectionProps {
  status: PublicLibraryModeratorRequestMine;
  reload: () => Promise<void>;
  showApplication: ModeratorRole['showApplication'];
}

/**
 * The crop-library moderator role in the account settings: the application,
 * an admin's invitation, the moderator team profile (#3166), and giving the
 * role up (#2923).
 */
export function AccountSettingsModeratorSection({
  status, reload, showApplication,
}: AccountSettingsModeratorSectionProps) {
  const { t, i18n } = useTranslation('account');
  const { user, refreshUser } = useAuth();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const defaultTeamName = user?.public_display_name?.trim() || '';
  const defaultLanguage = normalizeLanguageTag(i18n.resolvedLanguage ?? i18n.language) ?? 'en';

  const [motivation, setMotivation] = useState('');
  const [teamName, setTeamName] = useState(
    () => status.profile?.team_name?.trim() || defaultTeamName,
  );
  const [languages, setLanguages] = useState<string[]>(
    () => (status.profile?.languages?.length ? status.profile.languages : [defaultLanguage]),
  );
  const [busy, setBusy] = useState<RoleAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [giveUpOpen, setGiveUpOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { hash, key } = useLocation();
  const initialKeyRef = useRef(key);
  const syncedProfileKeyRef = useRef<string | null>(
    status.profile ? `${status.profile.team_name}:${status.profile.languages.join(',')}` : null,
  );

  // Sync when the loaded moderator profile changes (e.g. after accepting or reload).
  useEffect(() => {
    if (!status.profile) return;
    const nextKey = `${status.profile.team_name}:${status.profile.languages.join(',')}`;
    if (syncedProfileKeyRef.current === nextKey) return;
    syncedProfileKeyRef.current = nextKey;
    setTeamName(status.profile.team_name.trim() || defaultTeamName);
    setLanguages(status.profile.languages.length ? status.profile.languages : [defaultLanguage]);
  }, [status.profile, defaultTeamName, defaultLanguage]);

  const teamValidation = {
    teamName: teamName.trim() ? '' : t('moderatorRequest.team.nameRequired'),
    languages: languages.length > 0 ? '' : t('moderatorRequest.team.languagesRequired'),
  };

  const applyFields = useSubmitFieldErrors({
    motivation: motivation.trim() ? '' : t('moderatorRequest.motivationRequired'),
    ...teamValidation,
  });

  const teamFields = useSubmitFieldErrors(teamValidation);

  // A notification links here; a later click on it shows the current state.
  useEffect(() => {
    if (hash !== `#${MODERATOR_ROLE_ANCHOR}`) return undefined;
    if (key !== initialKeyRef.current) void reload();
    const frame = window.requestAnimationFrame(() => {
      headingRef.current?.scrollIntoView?.({ block: 'start' });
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
    if (blockInGuestDemo() || !applyFields.validate()) return;
    setBusy('apply');
    setError(null);
    try {
      const response = await publicLibraryModeratorRequestAPI.create(
        motivation.trim(),
        teamName.trim(),
        languages,
      );
      showGlobalSnackbar({ message: t('moderatorRequest.success'), severity: 'success' });
      setMotivation('');
      applyFields.reset();
      showApplication(response.data);
    } catch (applyError) {
      showError(applyError);
      await reload();
    } finally {
      setBusy(null);
    }
  };

  const saveProfile = async (): Promise<void> => {
    if (blockInGuestDemo() || !teamFields.validate()) return;
    setBusy('saveProfile');
    setError(null);
    try {
      const { data } = await publicLibraryModeratorAPI.updateMe(teamName.trim(), languages);
      syncedProfileKeyRef.current = `${data.team_name}:${data.languages.join(',')}`;
      setTeamName(data.team_name);
      setLanguages(data.languages);
      teamFields.reset();
      showGlobalSnackbar({ message: t('moderatorRequest.team.saved'), severity: 'success' });
      await reload();
    } catch (saveError) {
      showError(saveError);
    } finally {
      setBusy(null);
    }
  };

  const acceptInvitation = async (invitationId: number): Promise<void> => {
    if (blockInGuestDemo() || !teamFields.validate()) return;
    await changeRole(
      'accept',
      () => publicLibraryModeratorAPI.acceptInvitation(invitationId, teamName.trim(), languages),
      t('moderatorRequest.invitation.accepted'),
    );
  };

  const changeRole = async (
    action: Exclude<RoleAction, 'apply' | 'saveProfile'>,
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
        <Stack spacing={2}>
          <Alert severity="success" sx={settingsFlatAlertSx}>{t('moderatorRequest.alreadyModerator')}</Alert>
          <ModeratorTeamFields
            teamName={teamName}
            languages={languages}
            teamNameError={teamFields.messageFor('teamName')}
            languagesError={teamFields.messageFor('languages')}
            teamNameRef={teamFields.inputRefFor('teamName')}
            languagesRef={teamFields.inputRefFor('languages')}
            disabled={busy !== null}
            onTeamNameChange={setTeamName}
            onLanguagesChange={setLanguages}
          />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button
              variant="contained"
              onClick={() => void saveProfile()}
              disabled={busy !== null}
              loading={busy === 'saveProfile'}
              loadingPosition="start"
              sx={actionButtonSx}
              data-testid="moderator-team-save"
            >
              {t('moderatorRequest.team.save')}
            </Button>
            {status.can_give_up ? (
              <Button
                variant="outlined"
                color="error"
                onClick={() => setGiveUpOpen(true)}
                disabled={busy !== null}
                sx={actionButtonSx}
              >
                {t('moderatorRequest.giveUp.action')}
              </Button>
            ) : null}
          </Stack>
        </Stack>
      );
    }
    if (invitation) {
      return (
        <Stack spacing={1.5}>
          <Alert severity="info" sx={settingsFlatAlertSx}>{t('moderatorRequest.invitation.invited')}</Alert>
          <Typography variant="body2">{t('moderatorRequest.invitation.role')}</Typography>
          <Box>
            <ManualChapterLink chapter="library-moderation" />
          </Box>
          <ModeratorTeamFields
            teamName={teamName}
            languages={languages}
            teamNameError={teamFields.messageFor('teamName')}
            languagesError={teamFields.messageFor('languages')}
            teamNameRef={teamFields.inputRefFor('teamName')}
            languagesRef={teamFields.inputRefFor('languages')}
            disabled={busy !== null}
            onTeamNameChange={setTeamName}
            onLanguagesChange={setLanguages}
          />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button
              variant="contained"
              disabled={busy !== null}
              onClick={() => void acceptInvitation(invitation.id)}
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
          inputRef={applyFields.inputRefFor('motivation')}
          error={Boolean(applyFields.messageFor('motivation'))}
          helperText={applyFields.messageFor('motivation') || undefined}
          value={motivation}
          onChange={(event) => setMotivation(event.target.value)}
          multiline
          minRows={3}
          maxRows={4}
          sx={[wideStackedFieldSx, settingsSectionScrollMarginSx]}
          slotProps={{ htmlInput: { maxLength: 2000 } }}
        />
        <ModeratorTeamFields
          teamName={teamName}
          languages={languages}
          teamNameError={applyFields.messageFor('teamName')}
          languagesError={applyFields.messageFor('languages')}
          teamNameRef={applyFields.inputRefFor('teamName')}
          languagesRef={applyFields.inputRefFor('languages')}
          disabled={busy !== null}
          onTeamNameChange={setTeamName}
          onLanguagesChange={setLanguages}
        />
        <Box>
          <Button
            variant="outlined"
            onClick={() => void apply()}
            disabled={busy !== null}
            loading={busy === 'apply'}
            loadingPosition="start"
            sx={actionButtonSx}
          >
            <span>
              {busy === 'apply' ? t('moderatorRequest.sending') : t('moderatorRequest.submit')}
            </span>
          </Button>
        </Box>
      </Stack>
    );
  };

  return (
    <Stack spacing={2} id={MODERATOR_ROLE_ANCHOR} sx={settingsSectionScrollMarginSx}>
      <Typography
        ref={headingRef}
        component="h3"
        variant="subtitle1"
        tabIndex={-1}
        sx={settingsSectionScrollMarginSx}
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
