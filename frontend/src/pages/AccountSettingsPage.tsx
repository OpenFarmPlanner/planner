import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
} from '../api/api';
import {
  changePassword,
  getAccountDataExport,
  getAuthErrorMessage,
  requestEmailChange,
  updateProfile,
  updatePublicDisplayName,
} from '../auth/authApi';
import { useAuth } from '../auth/useAuth';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import { GuestDemoNotice } from '../components/GuestDemoNotice';
import { useTranslation } from '../i18n';
import { buildDownloadFilename } from '../utils/downloadFilename';
import { useNavigationBlocker } from '../hooks/useNavigationBlocker';
import { enableDevOnboardingPreview } from '../projects/devOnboardingPreview';
import { useAccountHints } from '../auth/accountHintsContext';
import {
  mediumStackedFieldSx,
  wideSingleColumnFieldSx,
} from '../components/forms/formLayout';
import { actionButtonSx, useSectionSubmit } from './accountSettingsForm';
import { AccountSettingsModeratorSection } from './accountSettingsModeratorSection';
import { useModeratorRole } from './useModeratorRole';
import { InlineEditor, SectionAlerts } from './accountSettingsCards';
import { EMAIL_PATTERN } from './projectSettingsMembers';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { AccountSettingsSocialMethods } from './accountSettingsSocialCard';
import AccountSettingsApiTokensCard from './accountSettingsApiTokensCard';
import AccountSettingsCropLibraryTokenCard from './accountSettingsCropLibraryTokenCard';
import AccountSettingsMcpConnectionsCard from './accountSettingsMcpConnectionsCard';
import { AccountLanguageSelect } from '../i18n/LanguageSwitcher';
import { SettingsLayout, type SettingsLayoutSection } from '../components/settings/SettingsLayout';
import type { AccountSettingsSectionId } from '../components/settings/settingsSearchEntries';
import { SettingsSection } from '../components/settings/SettingsSection';
import { BackToProjectLink } from '../navigation/BackToProjectLink';
import { AccountSettingsWhatsNewSection, WHATS_NEW_SECTION_ID } from './accountSettingsWhatsNewSection';

export default function AccountSettingsPage() {
  const { user, requestAccountDeletion, refreshUser } = useAuth();
  const hints = useAccountHints();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const { t } = useTranslation('account');
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [publicDisplayName, setPublicDisplayName] = useState(user?.public_display_name ?? '');
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');

  const profileSection = useSectionSubmit(t('profileSaved'), t('errors.generic'));
  const publicProfileSection = useSectionSubmit(t('profileSaved'), t('errors.generic'));
  const moderatorRole = useModeratorRole();
  const emailSection = useSectionSubmit(t('security.emailConfirmationSent'), t('errors.generic'));
  const passwordSection = useSectionSubmit(t('security.passwordChanged'), t('errors.generic'));
  const dataExportSection = useSectionSubmit(t('dataExport.success'), t('errors.generic'));
  const hintsSection = useSectionSubmit(t('hints.resetDone'), t('hints.saveFailed'));

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [activeEditor, setActiveEditor] = useState<'displayName' | 'publicDisplayName' | 'email' | 'password' | null>(null);

  // Accounts created through Google/Microsoft have no password to confirm
  // sensitive actions with; the backend accepts the authenticated session
  // instead (see accounts/views.py `_password_confirmation_is_valid`).
  const hasPassword = user?.has_password ?? true;
  const deletePhrase = t('deletePhrase');
  const deleteConsequences = t('deleteDescription');
  const requiresDeletePhrase = deleteConfirmationText.trim() === deletePhrase;
  const canDelete = (!hasPassword || deletePassword.trim().length > 0) && requiresDeletePhrase;

  const hasUnsavedChanges = useMemo(() => {
    if (activeEditor === 'displayName') return displayName !== (user?.display_name ?? '');
    if (activeEditor === 'publicDisplayName') return publicDisplayName !== (user?.public_display_name ?? '');
    if (activeEditor === 'email') return !!newEmail || !!emailPassword;
    if (activeEditor === 'password') return !!currentPassword || !!newPassword || !!repeatPassword;
    return false;
  }, [
    activeEditor,
    currentPassword,
    displayName,
    emailPassword,
    newEmail,
    newPassword,
    publicDisplayName,
    repeatPassword,
    user?.display_name,
    user?.public_display_name,
  ]);

  useNavigationBlocker(hasUnsavedChanges, t('unsavedChangesWarning'));

  // The guest demo has no real account: every account change is rejected by
  // the backend, so the explanation comes before the form instead of after it.
  const invalidNewEmail = EMAIL_PATTERN.test(newEmail.trim()) ? '' : t('common:validation.invalidEmail');
  const emailFields = useSubmitFieldErrors({
    newEmail: newEmail.trim() ? invalidNewEmail : t('security.errors.newEmailRequired'),
    password: hasPassword && !emailPassword.trim() ? t('security.errors.currentPasswordRequired') : '',
  });
  const passwordFields = useSubmitFieldErrors({
    current: currentPassword ? '' : t('security.errors.currentPasswordRequired'),
    next: newPassword ? '' : t('security.errors.newPasswordRequired'),
    repeat: repeatPassword ? '' : t('security.errors.repeatPasswordRequired'),
  });

  const openEditor = (editor: NonNullable<typeof activeEditor>): void => {
    if (!blockInGuestDemo()) {
      emailFields.reset();
      passwordFields.reset();
      setActiveEditor(editor);
    }
  };

  const closeDisplayNameEditor = (): void => {
    setActiveEditor(null);
    setDisplayName(user?.display_name ?? '');
    profileSection.clearError();
  };

  const closePublicDisplayNameEditor = (): void => {
    setActiveEditor(null);
    setPublicDisplayName(user?.public_display_name ?? '');
    publicProfileSection.clearError();
  };

  const closeEmailEditor = (): void => {
    setActiveEditor(null);
    setNewEmail('');
    setEmailPassword('');
    emailSection.clearError();
  };

  const closePasswordEditor = (): void => {
    setActiveEditor(null);
    setCurrentPassword('');
    setNewPassword('');
    setRepeatPassword('');
    passwordSection.clearError();
  };

  const handleProfileSave = (): Promise<void> =>
    profileSection.submit(
      () => updateProfile(displayName),
      async () => {
        await refreshUser();
        setActiveEditor(null);
      },
    );

  const handlePublicProfileSave = (): Promise<void> =>
    publicProfileSection.submit(
      () => updatePublicDisplayName(publicDisplayName),
      async () => {
        await refreshUser();
        setActiveEditor(null);
      },
    );

  const handleEmailChangeRequest = async (): Promise<void> => {
    if (!emailFields.validate()) return;
    await emailSection.submit(() => requestEmailChange(newEmail, emailPassword), closeEmailEditor);
  };

  const handlePasswordChange = async (): Promise<void> => {
    if (!passwordFields.validate()) return;
    await passwordSection.submit(() => changePassword(currentPassword, newPassword, repeatPassword), closePasswordEditor);
  };

  const handleDataExport = async (): Promise<void> => {
    if (blockInGuestDemo()) {
      return;
    }
    await dataExportSection.submit(async () => {
      const payload = await getAccountDataExport();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildDownloadFilename(t, 'accountDataExport', 'json');
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    });
  };

  const handleResetHints = (): void => {
    if (hints && !blockInGuestDemo()) void hintsSection.submit(hints.reset);
  };

  const handleShowOnboardingPreview = (): void => {
    enableDevOnboardingPreview();
    localStorage.removeItem('activeProjectId');
    navigate('/app/project-selection');
  };

  const handleDelete = async (): Promise<void> => {
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      const response = await requestAccountDeletion(deletePassword);
      setDeleteDialogOpen(false);
      navigate('/login', { replace: true, state: { deletionScheduled: response.scheduled_deletion_at } });
    } catch (error) {
      setDeleteError(getAuthErrorMessage(error, t('errors.delete')));
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const sections: SettingsLayoutSection<AccountSettingsSectionId>[] = [
    { id: 'profile', label: t('sections.profile') },
    { id: 'language', label: t('sections.language') },
    { id: 'security', label: t('sections.security') },
    { id: 'api-access', label: t('sections.apiAccess') },
    { id: 'privacy', label: t('sections.privacy') },
    { id: 'hints', label: t('hints.title') },
    { id: WHATS_NEW_SECTION_ID, label: t('whatsNew.title') },
    ...(import.meta.env.DEV ? [{ id: 'developer' as const, label: t('developer.title') }] : []),
    { id: 'delete-account', label: t('sections.deleteAccount'), tone: 'danger' },
  ];

  return (
    <Box sx={{ p: { xs: 2, sm: 3 }, width: '100%', boxSizing: 'border-box' }}>
      <Stack spacing={2}>
        <Box>
          <BackToProjectLink />
        </Box>
        <GuestDemoNotice messageKey="accountSettingsNotice" />
        {/* The sections appear once the moderator status is known, so none of them shifts after a section was
            reached by a link or is about to be tapped (#2375). */}
        {moderatorRole.status === null ? (
          <Typography color="text.secondary">{t('common:messages.loading')}</Typography>
        ) : (
        <SettingsLayout sections={sections} navPlacement="side">
          <SettingsSection id="profile" title={t('sections.profile')}>
        <Stack spacing={2}>
          <Typography>
            <strong>{t('email')}:</strong> {user?.email}
          </Typography>
          <Typography>
            <strong>{t('displayName')}:</strong> {user?.display_name || t('noDisplayName')}
          </Typography>
          <SectionAlerts error={profileSection.error} />
          <Box>
            {activeEditor !== 'displayName' ? (
              <Button variant="outlined" onClick={() => openEditor('displayName')} sx={actionButtonSx}>
                {t('actions.editDisplayName')}
              </Button>
            ) : null}
          </Box>
          <InlineEditor
            open={activeEditor === 'displayName'}
            saveLabel={t('actions.save')}
            onSave={() => void handleProfileSave()}
            onCancel={closeDisplayNameEditor}
            submitting={profileSection.submitting}
          >
            <TextField
              label={t('displayName')}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              sx={wideSingleColumnFieldSx}
              slotProps={{ htmlInput: { maxLength: 255 } }}
            />
          </InlineEditor>

          <Divider />

          <Typography component="h3" variant="subtitle1">
            {t('sections.publicProfile')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('publicProfile.description')}
          </Typography>
          <Typography>
            <strong>{t('publicProfile.publicDisplayName')}:</strong>{' '}
            {user?.public_display_name || t('publicProfile.noPublicDisplayName')}
          </Typography>
          <SectionAlerts error={publicProfileSection.error} />
          <Box>
            {activeEditor !== 'publicDisplayName' ? (
              <Button variant="outlined" onClick={() => openEditor('publicDisplayName')} sx={actionButtonSx}>
                {user?.public_display_name
                  ? t('publicProfile.actions.editPublicDisplayName')
                  : t('publicProfile.actions.setPublicDisplayName')}
              </Button>
            ) : null}
          </Box>
          <InlineEditor
            open={activeEditor === 'publicDisplayName'}
            saveLabel={t('actions.save')}
            onSave={() => void handlePublicProfileSave()}
            onCancel={closePublicDisplayNameEditor}
            submitting={publicProfileSection.submitting}
          >
            <TextField
              label={t('publicProfile.publicDisplayName')}
              value={publicDisplayName}
              onChange={(event) => setPublicDisplayName(event.target.value)}
              sx={wideSingleColumnFieldSx}
              helperText={`${t('publicProfile.transparencyHint')} ${t('publicProfile.helperText')}`}
              slotProps={{ htmlInput: { maxLength: 255 } }}
            />
          </InlineEditor>

          <Divider />

          <AccountSettingsModeratorSection
            status={moderatorRole.status}
            reload={moderatorRole.reload}
            showApplication={moderatorRole.showApplication}
          />
        </Stack>
          </SettingsSection>

          <SettingsSection id="language" title={t('sections.language')} description={t('language.description')}>
            <AccountLanguageSelect />
          </SettingsSection>

          <SettingsSection id="security" title={t('sections.security')}>
        <Stack spacing={2}>
          <Typography component="h3" variant="subtitle1">
            {t('security.credentials')}
          </Typography>

          <SectionAlerts error={emailSection.error} />
          <SectionAlerts error={passwordSection.error} />

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <Button
              variant={activeEditor === 'email' ? 'contained' : 'outlined'}
              onClick={() => openEditor('email')}
              sx={actionButtonSx}
            >
              {t('security.changeEmailTitle')}
            </Button>
            {hasPassword ? (
              <Button
                variant={activeEditor === 'password' ? 'contained' : 'outlined'}
                onClick={() => openEditor('password')}
                sx={actionButtonSx}
              >
                {t('security.changePasswordTitle')}
              </Button>
            ) : null}
          </Stack>

          {hasPassword ? null : (
            <Typography variant="body2" color="text.secondary">
              {t('security.noPasswordHint')}
            </Typography>
          )}

          <InlineEditor
            open={activeEditor === 'email'}
            saveLabel={t('actions.sendConfirmationLink')}
            onSave={() => void handleEmailChangeRequest()}
            onCancel={closeEmailEditor}
            submitting={emailSection.submitting}
          >
            <TextField
              label={t('security.newEmail')}
              inputRef={emailFields.inputRefFor('newEmail')}
              error={Boolean(emailFields.messageFor('newEmail'))}
              helperText={emailFields.messageFor('newEmail') || undefined}
              type="email"
              sx={wideSingleColumnFieldSx}
              value={newEmail}
              onChange={(event) => setNewEmail(event.target.value)}
            />
            {hasPassword ? (
              <TextField
                label={t('currentPassword')}
                inputRef={emailFields.inputRefFor('password')}
                error={Boolean(emailFields.messageFor('password'))}
                helperText={emailFields.messageFor('password') || undefined}
                type="password"
                sx={mediumStackedFieldSx}
                value={emailPassword}
                onChange={(event) => setEmailPassword(event.target.value)}
              />
            ) : null}
          </InlineEditor>

          <InlineEditor
            open={activeEditor === 'password'}
            saveLabel={t('actions.savePassword')}
            onSave={() => void handlePasswordChange()}
            onCancel={closePasswordEditor}
            submitting={passwordSection.submitting}
          >
            <TextField
              label={t('currentPassword')}
                inputRef={passwordFields.inputRefFor('current')}
                error={Boolean(passwordFields.messageFor('current'))}
                helperText={passwordFields.messageFor('current') || undefined}
              type="password"
              sx={mediumStackedFieldSx}
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
            <TextField
              label={t('security.newPassword')}
              inputRef={passwordFields.inputRefFor('next')}
              error={Boolean(passwordFields.messageFor('next'))}
              helperText={passwordFields.messageFor('next') || undefined}
              type="password"
              sx={mediumStackedFieldSx}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <TextField
              label={t('security.repeatNewPassword')}
              inputRef={passwordFields.inputRefFor('repeat')}
              error={Boolean(passwordFields.messageFor('repeat'))}
              helperText={passwordFields.messageFor('repeat') || undefined}
              type="password"
              sx={mediumStackedFieldSx}
              value={repeatPassword}
              onChange={(event) => setRepeatPassword(event.target.value)}
            />
          </InlineEditor>

          <Divider />

          <Typography component="h3" variant="subtitle1">
            {t('loginMethods.title')}
          </Typography>
          <AccountSettingsSocialMethods />
        </Stack>
          </SettingsSection>

          <SettingsSection id="api-access" title={t('sections.apiAccess')}>
            <Stack spacing={3}>
              <AccountSettingsApiTokensCard />
              <Divider />
              <AccountSettingsMcpConnectionsCard />
              {/* Only platform admins have a crop-library token. */}
              {user?.is_superuser ? (
                <>
                  <Divider />
                  <AccountSettingsCropLibraryTokenCard />
                </>
              ) : null}
            </Stack>
          </SettingsSection>

          <SettingsSection id="privacy" title={t('sections.privacy')} description={t('dataExport.description')}>
            <Stack spacing={2}>
              <SectionAlerts error={dataExportSection.error} />
              <Box>
                <Button
                  variant="outlined"
                  onClick={() => void handleDataExport()}
                  disabled={dataExportSection.submitting}
                  sx={actionButtonSx}
                >
                  {t('dataExport.downloadButton')}
                </Button>
              </Box>
            </Stack>
          </SettingsSection>

          <SettingsSection id="hints" title={t('hints.title')} description={t('hints.description')}>
            <Stack spacing={2}>
              <SectionAlerts error={hintsSection.error} />
              <Box>
                <Button variant="outlined" onClick={handleResetHints} disabled={!hints || hintsSection.submitting} sx={actionButtonSx}>
                  {t('hints.resetAction')}
                </Button>
              </Box>
            </Stack>
          </SettingsSection>

          <AccountSettingsWhatsNewSection />

          {import.meta.env.DEV ? (
            <SettingsSection id="developer" title={t('developer.title')}>
              <Button variant="outlined" onClick={handleShowOnboardingPreview} sx={actionButtonSx}>
                {t('developer.showOnboardingAction')}
              </Button>
            </SettingsSection>
          ) : null}

          <SettingsSection
            id="delete-account"
            tone="danger"
            title={t('sections.deleteAccount')}
            description={deleteConsequences}
          >
            <Button
              color="error"
              variant="outlined"
              onClick={() => { if (!blockInGuestDemo()) setDeleteDialogOpen(true); }}
              sx={actionButtonSx}
            >
              {t('deleteButton')}
            </Button>
          </SettingsSection>
        </SettingsLayout>
        )}
      </Stack>

      <Dialog open={deleteDialogOpen} onClose={() => setDeleteDialogOpen(false)} fullWidth maxWidth="sm"
        aria-labelledby="account-deletion-title" aria-describedby="account-deletion-consequences">
        <DialogTitle id="account-deletion-title">{t('dialogTitle')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Alert id="account-deletion-consequences" severity="warning">{deleteConsequences}</Alert>
            {hasPassword ? (
              <TextField
                sx={mediumStackedFieldSx}
                type="password"
                label={t('currentPassword')}
                value={deletePassword}
                onChange={(event) => setDeletePassword(event.target.value)}
              />
            ) : null}
            <TextField
              sx={wideSingleColumnFieldSx}
              label={t('deletePhraseLabel')}
              value={deleteConfirmationText}
              onChange={(event) => setDeleteConfirmationText(event.target.value)}
              helperText={t('deletePhraseHelper', { phrase: deletePhrase })}
            />
            {deleteError ? <Alert severity="error">{deleteError}</Alert> : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteDialogOpen(false)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" disabled={!canDelete || deleteSubmitting} onClick={() => void handleDelete()}>
            {t('confirmDelete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
