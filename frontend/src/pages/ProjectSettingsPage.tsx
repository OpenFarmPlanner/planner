import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useOutletContext } from 'react-router';
import { projectAPI, type ProjectInvitationPayload, type ProjectMemberPayload, type ProjectRegion } from '../api/api';
import { useAuth } from '../auth/useAuth';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { SettingsLayout, type SettingsLayoutSection } from '../components/settings/SettingsLayout';
import type { ProjectSettingsSectionId } from '../components/settings/settingsSearchEntries';
import { SettingsSection } from '../components/settings/SettingsSection';
import {
  SETTINGS_CONTENT_MAX_WIDTH,
  settingsActionButtonSx,
  settingsFlatAlertSx,
} from '../components/settings/settingsStyles';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import { CurrencyField } from '../components/inputs/CurrencyField';
import { extractApiErrorMessage } from '../api/errors';
import { useTranslation } from '../i18n';
import { supportsRegionalCropNames } from '../i18n/languages';
import { showProjectDeleteUndoSnackbar } from '../projects/projectDeletionFeedback';
import { compactFieldSx, formRowSx, wideFieldSx, wideSingleColumnFieldSx } from '../components/forms/formLayout';
import { SeasonPatternCard } from '../seasons/SeasonPatternCard';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { currencyForRegion } from '../utils/currency';
import { bedDimensionInputFormat } from '../components/hierarchy/utils/bedDimensions';
import { focusFirstInvalidField } from '../utils/formValidation';
import { useMeasurements } from '../hooks/useMeasurements';
import { formatMeasurementForInput, type UnitSystem } from '../utils/measurementConversion';
import { ProjectExportSection } from './ProjectExportSection';
import { ProjectSettingsMembersSection } from './projectSettingsMembersSection';
import { ProjectSettingsSchedulingSection } from './projectSettingsSchedulingSection';
import type { MembersFeedback, ProjectRole } from './projectSettingsMembers';

const showSuccess = (message: string): void => showGlobalSnackbar({ message, severity: 'success' });

const bedDimensionsDraft = (length: number | null, width: number | null, system: UnitSystem, locale: string) => ({
  length: length === null ? '' : formatMeasurementForInput(length, 'length', system, locale, bedDimensionInputFormat),
  width: width === null ? '' : formatMeasurementForInput(width, 'length', system, locale, bedDimensionInputFormat),
});

const isInvalidDimension = (draft: string, value: number | null): boolean =>
  draft.trim() !== '' && (value === null || !Number.isFinite(value) || value <= 0);

export default function ProjectSettingsPage() {
  const { t, i18n } = useTranslation('projectInvitations');
  const showRegionalCropNames = supportsRegionalCropNames(i18n.resolvedLanguage ?? i18n.language);
  const measurements = useMeasurements();
  const { system, locale: numberLocale } = measurements;
  const navigate = useNavigate();
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const { user, refreshUser, activeProjectId } = useAuth();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const resolvedActiveProjectId = activeProjectId ?? Number(window.localStorage.getItem('activeProjectId'));
  const activeMembership = useMemo(
    () => (user?.memberships ?? []).find((membership) => membership.project_id === resolvedActiveProjectId),
    [resolvedActiveProjectId, user?.memberships],
  );

  const [membersFeedback, setMembersFeedback] = useState<MembersFeedback | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [invitations, setInvitations] = useState<ProjectInvitationPayload[]>([]);
  const [members, setMembers] = useState<ProjectMemberPayload[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [pendingRemovalMember, setPendingRemovalMember] = useState<ProjectMemberPayload | null>(null);
  const [memberLoadError, setMemberLoadError] = useState<string | null>(null);
  const [invitationLoadError, setInvitationLoadError] = useState<string | null>(null);
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [projectNameError, setProjectNameError] = useState<string | null>(null);
  const [projectRegionDraft, setProjectRegionDraft] = useState<ProjectRegion>('germany');
  const [defaultCurrencyDraft, setDefaultCurrencyDraft] = useState('');
  const [unitSystemDraft, setUnitSystemDraft] = useState<UnitSystem>('metric');
  const [defaultBedDraft, setDefaultBedDraft] = useState({ length: '', width: '' });
  const [isSavingGeneral, setIsSavingGeneral] = useState(false);
  const [invalidGeneralFocusRequest, setInvalidGeneralFocusRequest] = useState<{
    seq: number;
    target: 'name' | 'length' | 'width';
  } | null>(null);
  const isSavingGeneralRef = useRef(false);
  const projectNameFieldRef = useRef<HTMLDivElement | null>(null);
  const projectNameInputRef = useRef<HTMLInputElement | null>(null);
  const bedLengthFieldRef = useRef<HTMLDivElement | null>(null);
  const bedLengthInputRef = useRef<HTMLInputElement | null>(null);
  const bedWidthFieldRef = useRef<HTMLDivElement | null>(null);
  const bedWidthInputRef = useRef<HTMLInputElement | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [isDeletingProject, setIsDeletingProject] = useState(false);

  const isProjectAdmin = activeMembership?.role === 'admin';
  const canManageMembers = isProjectAdmin;
  const normalizedProjectName = projectNameDraft.trim();
  const activeProjectRegion = activeMembership?.project_region ?? 'germany';
  const activeDefaultCurrency = activeMembership?.project_default_currency ?? '';
  const activeDefaultBedLength = activeMembership?.project_default_bed_length_m ?? null;
  const activeDefaultBedWidth = activeMembership?.project_default_bed_width_m ?? null;
  const defaultBedLength = measurements.parse(defaultBedDraft.length, 'length', activeDefaultBedLength);
  const defaultBedWidth = measurements.parse(defaultBedDraft.width, 'length', activeDefaultBedWidth);
  const lengthInvalid = isInvalidDimension(defaultBedDraft.length, defaultBedLength);
  const widthInvalid = isInvalidDimension(defaultBedDraft.width, defaultBedWidth);
  const hasProjectNameChanges = normalizedProjectName !== (activeMembership?.project_name ?? '');
  const hasRegionChanges = showRegionalCropNames && projectRegionDraft !== activeProjectRegion;
  const hasCurrencyChanges = defaultCurrencyDraft !== activeDefaultCurrency;
  const hasUnitSystemChanges = unitSystemDraft !== system;
  const hasBedLengthChanges = lengthInvalid || defaultBedLength !== activeDefaultBedLength;
  const hasBedWidthChanges = widthInvalid || defaultBedWidth !== activeDefaultBedWidth;
  const hasGeneralChanges = hasProjectNameChanges || hasRegionChanges || hasCurrencyChanges
    || hasUnitSystemChanges || hasBedLengthChanges || hasBedWidthChanges;
  const canDeleteProject = deleteConfirmationText === (activeMembership?.project_name ?? '');
  const canQuickDeleteProjectInDev = import.meta.env.DEV && isProjectAdmin;

  useEffect(() => {
    if (!invalidGeneralFocusRequest) {
      return;
    }
    focusFirstInvalidField([
      invalidGeneralFocusRequest.target === 'name' && {
        focusTarget: projectNameInputRef.current,
        scrollTarget: projectNameFieldRef.current,
      },
      invalidGeneralFocusRequest.target === 'length' && {
        focusTarget: bedLengthInputRef.current,
        scrollTarget: bedLengthFieldRef.current,
      },
      invalidGeneralFocusRequest.target === 'width' && {
        focusTarget: bedWidthInputRef.current,
        scrollTarget: bedWidthFieldRef.current,
      },
    ]);
  }, [invalidGeneralFocusRequest]);



  const loadInvitations = useCallback(async (): Promise<void> => {
    if (!activeMembership || !canManageMembers) {
      setInvitations([]);
      setInvitationLoadError(null);
      return;
    }
    try {
      const response = await projectAPI.listInvitations(activeMembership.project_id);
      setInvitations(response.data);
      setInvitationLoadError(null);
    } catch {
      setInvitations([]);
      setInvitationLoadError(t('listLoadFailed'));
    }
  }, [activeMembership, canManageMembers, setInvitations, setInvitationLoadError, t]);

  const loadMembers = useCallback(async (): Promise<void> => {
    if (!activeMembership) {
      return;
    }
    try {
      const response = await projectAPI.listMembers(activeMembership.project_id);
      setMembers(response.data);
      setMemberLoadError(null);
    } catch {
      setMembers([]);
      setMemberLoadError(t('memberListLoadFailed'));
    } finally {
      setMembersLoaded(true);
    }
  }, [activeMembership, setMembers, setMemberLoadError, t]);

  useEffect(() => {
    setMembersLoaded(false);
  }, [resolvedActiveProjectId]);

  useEffect(() => {
    window.setTimeout(() => {
      void loadMembers();
    }, 0);
  }, [loadMembers]);

  useEffect(() => {
    window.setTimeout(() => {
      void loadInvitations();
    }, 0);
  }, [loadInvitations]);

  useEffect(() => {
    setProjectNameDraft(activeMembership?.project_name ?? '');
    setProjectRegionDraft(activeProjectRegion);
    setDefaultCurrencyDraft(activeDefaultCurrency);
    setUnitSystemDraft(system);
    setDefaultBedDraft(bedDimensionsDraft(activeDefaultBedLength, activeDefaultBedWidth, system, numberLocale));
    setProjectNameError(null);
  }, [activeMembership?.project_name, activeProjectRegion, activeDefaultCurrency,
    activeDefaultBedLength, activeDefaultBedWidth, system, numberLocale, resolvedActiveProjectId]);

  if (!activeMembership) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="info">{t('noActiveProject')}</Alert>
      </Box>
    );
  }

  const handleInvite = async (email: string, role: ProjectRole): Promise<boolean> => {
    setMembersFeedback(null);
    try {
      const response = await projectAPI.invite(activeMembership.project_id, { email, role });
      const data = response.data as { code?: string; mail_sent?: boolean; invite_link?: string };
      if (!data.mail_sent && data.invite_link) {
        // The link has to stay on screen so the admin can pass it on by hand.
        setMembersFeedback({ severity: 'warning', text: `${t('inviteSentNoMail')} ${data.invite_link}` });
      } else {
        showSuccess(data.code === 'invitation_resent' ? t('inviteResent') : t('inviteSent'));
      }
      await loadInvitations();
      return true;
    } catch (inviteError: unknown) {
      const message = extractApiErrorMessage(inviteError, t, t('inviteFailed'));
      setMembersFeedback({ severity: 'error', text: message });
      return false;
    }
  };

  const validateProjectName = (): string | null => {
    if (normalizedProjectName.length === 0) {
      return t('projectRename.empty');
    }
    if (normalizedProjectName.length < 2) {
      return t('projectRename.minLength');
    }
    return null;
  };

  const handleGeneralCancel = (): void => {
    setProjectNameDraft(activeMembership.project_name);
    setProjectRegionDraft(activeProjectRegion);
    setDefaultCurrencyDraft(activeDefaultCurrency);
    setUnitSystemDraft(system);
    setDefaultBedDraft(bedDimensionsDraft(activeDefaultBedLength, activeDefaultBedWidth, system, numberLocale));
    setProjectNameError(null);
    setGeneralError(null);
  };

  const handleGeneralSave = async (event?: FormEvent<HTMLFormElement>): Promise<void> => {
    event?.preventDefault();
    if (!isProjectAdmin || isSavingGeneralRef.current || !hasGeneralChanges) {
      return;
    }
    const nameError = hasProjectNameChanges ? validateProjectName() : null;
    setProjectNameError(nameError);
    if (nameError || lengthInvalid || widthInvalid) {
      setInvalidGeneralFocusRequest((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        target: nameError ? 'name' : lengthInvalid ? 'length' : 'width',
      }));
      return;
    }

    isSavingGeneralRef.current = true;
    setIsSavingGeneral(true);
    setGeneralError(null);
    try {
      await projectAPI.update(activeMembership.project_id, {
        ...(hasProjectNameChanges ? { name: normalizedProjectName } : {}),
        ...(hasRegionChanges ? { region: projectRegionDraft } : {}),
        ...(hasCurrencyChanges ? { default_currency: defaultCurrencyDraft } : {}),
        ...(hasUnitSystemChanges ? { unit_system: unitSystemDraft } : {}),
        ...(hasBedLengthChanges ? { default_bed_length_m: defaultBedLength } : {}),
        ...(hasBedWidthChanges ? { default_bed_width_m: defaultBedWidth } : {}),
      });
      await refreshUser();
      setProjectNameDraft(normalizedProjectName);
      showSuccess(t('general.saved'));
    } catch {
      setGeneralError(t('general.saveError'));
    } finally {
      isSavingGeneralRef.current = false;
      setIsSavingGeneral(false);
    }
  };

  const handleDeleteDialogClose = (): void => {
    if (isDeletingProject) {
      return;
    }
    setDeleteDialogOpen(false);
    setDeleteConfirmationText('');
  };

  const handleProjectDelete = async (options: { skipNameConfirmation?: boolean } = {}): Promise<void> => {
    const skipNameConfirmation = options.skipNameConfirmation === true;
    if (!activeMembership || !isProjectAdmin || (!skipNameConfirmation && !canDeleteProject)) {
      return;
    }

    const deletedProjectId = activeMembership.project_id;
    setIsDeletingProject(true);
    setDeleteError(null);
    try {
      await projectAPI.delete(deletedProjectId);
      setDeleteDialogOpen(false);
      setDeleteConfirmationText('');
      await refreshUser();
      showProjectDeleteUndoSnackbar({
        projectId: deletedProjectId,
        deletedMessage: t('projectDelete.success'),
        undoLabel: t('projectDelete.undo'),
        restoreSuccessMessage: t('projectDelete.restoreSuccess'),
        restoreErrorMessage: t('projectDelete.restoreError'),
        refreshUser,
      });
      navigate('/app/project-selection', { replace: true });
    } catch {
      setDeleteError(t('projectDelete.error'));
    } finally {
      setIsDeletingProject(false);
    }
  };

  const handleRevoke = async (invitationId: number): Promise<void> => {
    setMembersFeedback(null);
    try {
      await projectAPI.revokeInvitation(activeMembership.project_id, invitationId);
      await loadInvitations();
      showSuccess(t('revokeSuccess'));
    } catch {
      setMembersFeedback({ severity: 'error', text: t('revokeFailed') });
    }
  };

  const memberErrorMessage = (memberError: unknown, fallbackKey: string): string => {
    return extractApiErrorMessage(memberError, t, t(fallbackKey));
  };

  const handleMemberRoleChange = async (member: ProjectMemberPayload, nextRole: ProjectRole): Promise<void> => {
    setMembersFeedback(null);
    try {
      await projectAPI.updateMember(activeMembership.project_id, member.id, nextRole);
      showSuccess(t('memberRoleUpdated'));
      await loadMembers();
    } catch (memberError: unknown) {
      setMembersFeedback({ severity: 'error', text: memberErrorMessage(memberError, 'memberRoleUpdateFailed') });
    }
  };

  const handleRemoveMember = async (membershipId: number): Promise<void> => {
    setMembersFeedback(null);
    try {
      await projectAPI.removeMember(activeMembership.project_id, membershipId);
      showSuccess(t('memberRemoved'));
      setPendingRemovalMember(null);
      await loadMembers();
    } catch (memberError: unknown) {
      setPendingRemovalMember(null);
      setMembersFeedback({ severity: 'error', text: memberErrorMessage(memberError, 'memberRemoveFailed') });
    }
  };

  const sections: SettingsLayoutSection<ProjectSettingsSectionId>[] = [
    { id: 'general', label: t('general.title') },
    { id: 'season-pattern', label: t('navigation:seasonPattern.title') },
    { id: 'scheduling', label: t('scheduling.title') },
    { id: 'members', label: t('membersSectionTitle') },
    { id: 'project-export', label: t('crops:export.submit') },
    ...(isProjectAdmin ? [{ id: 'delete-project' as const, label: t('projectDelete.title'), tone: 'danger' as const }] : []),
  ];

  const generalDisabledReason = isSavingGeneral
    ? t('common:disabledReasons.busy')
    : !hasGeneralChanges
      ? t('common:disabledReasons.noChanges')
      : '';

  return (
    <Box sx={{ p: { xs: 2, sm: 3 }, width: '100%', maxWidth: SETTINGS_CONTENT_MAX_WIDTH, mx: 'auto', boxSizing: 'border-box' }}>
      <SettingsLayout sections={sections} navPlacement="top">
        <SettingsSection
          id="general"
          title={t('general.title')}
          actions={isProjectAdmin ? (
            <>
              <DisabledActionTooltip title={generalDisabledReason}>
                <Button
                  type="button"
                  onClick={handleGeneralCancel}
                  disabled={isSavingGeneral || !hasGeneralChanges}
                  sx={settingsActionButtonSx}
                >
                  {t('general.cancel')}
                </Button>
              </DisabledActionTooltip>
              <DisabledActionTooltip title={generalDisabledReason}>
                <Button
                  type="submit"
                  form="project-general-form"
                  variant="contained"
                  disabled={isSavingGeneral || !hasGeneralChanges}
                  sx={settingsActionButtonSx}
                >
                  {t('general.save')}
                </Button>
              </DisabledActionTooltip>
            </>
          ) : undefined}
        >
          <Stack
            component="form"
            id="project-general-form"
            noValidate
            spacing={2.5}
            onSubmit={(event) => void handleGeneralSave(event)}
          >
            <TextField
              ref={projectNameFieldRef}
              inputRef={projectNameInputRef}
              label={t('currentProjectLabel')}
              value={projectNameDraft}
              onChange={(event) => {
                const nextValue = event.target.value;
                setProjectNameDraft(nextValue);
                if (projectNameError !== null) {
                  const trimmed = nextValue.trim();
                  if (trimmed.length >= 2 || (projectNameError === t('projectRename.empty') && trimmed.length > 0)) {
                    setProjectNameError(null);
                  }
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setProjectNameDraft(activeMembership.project_name);
                  setProjectNameError(null);
                }
              }}
              disabled={!isProjectAdmin || isSavingGeneral}
              error={projectNameError !== null}
              helperText={projectNameError ?? undefined}
              sx={wideSingleColumnFieldSx}
              slotProps={{ htmlInput: { maxLength: 255 } }}
            />
            {showRegionalCropNames ? (
              <Box>
                <FormControl disabled={!isProjectAdmin || isSavingGeneral} sx={wideSingleColumnFieldSx}>
                  <InputLabel id="project-region-label">{t('projectRegion.label')}</InputLabel>
                  <Select
                    fullWidth
                    labelId="project-region-label"
                    label={t('projectRegion.label')}
                    value={projectRegionDraft}
                    onChange={(event) => setProjectRegionDraft(event.target.value as ProjectRegion)}
                  >
                    <MenuItem value="germany">{t('projectRegion.options.germany')}</MenuItem>
                    <MenuItem value="austria">{t('projectRegion.options.austria')}</MenuItem>
                    <MenuItem value="switzerland">{t('projectRegion.options.switzerland')}</MenuItem>
                  </Select>
                </FormControl>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {t('projectRegion.help')}
                </Typography>
              </Box>
            ) : null}
            <CurrencyField
              label={t('projectCurrency.label')}
              automaticLabel={t('projectCurrency.automatic', {
                currency: currencyForRegion(showRegionalCropNames ? projectRegionDraft : activeProjectRegion),
              })}
              value={defaultCurrencyDraft}
              onChange={setDefaultCurrencyDraft}
              disabled={!isProjectAdmin || isSavingGeneral}
              sx={wideSingleColumnFieldSx}
            />
            <FormControl disabled={!isProjectAdmin || isSavingGeneral} sx={wideSingleColumnFieldSx}>
              <InputLabel id="project-units-label">{t('projectUnits.label')}</InputLabel>
              <Select
                fullWidth
                labelId="project-units-label"
                label={t('projectUnits.label')}
                value={unitSystemDraft}
                onChange={(event) => setUnitSystemDraft(event.target.value as UnitSystem)}
              >
                <MenuItem value="metric">{t('projectUnits.options.metric')}</MenuItem>
                <MenuItem value="us_customary">{t('projectUnits.options.us_customary')}</MenuItem>
              </Select>
            </FormControl>
            <Stack component="fieldset" spacing={1.5} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>
              <Typography component="legend" variant="subtitle2">{t('bedDefaults.title')}</Typography>
              <Typography variant="body2" color="text.secondary">{t('bedDefaults.description')}</Typography>
              <Box sx={formRowSx}>
                {([
                  {
                    key: 'length',
                    label: t('hierarchy:columns.length', { unit: measurements.unit('length') }),
                    invalid: lengthInvalid,
                    fieldRef: bedLengthFieldRef,
                    inputRef: bedLengthInputRef,
                  },
                  {
                    key: 'width',
                    label: t('hierarchy:columns.width', { unit: measurements.unit('length') }),
                    invalid: widthInvalid,
                    fieldRef: bedWidthFieldRef,
                    inputRef: bedWidthInputRef,
                  },
                ] as const).map(({ key, label, invalid, fieldRef, inputRef }) => (
                  <TextField
                    key={key}
                    ref={fieldRef}
                    inputRef={inputRef}
                    label={label}
                    value={defaultBedDraft[key]}
                    onChange={event => setDefaultBedDraft(previous => ({ ...previous, [key]: event.target.value }))}
                    disabled={!isProjectAdmin || isSavingGeneral}
                    error={invalid}
                    helperText={invalid ? t('hierarchy:dialogs.bulkCreateBeds.positiveNumber') : undefined}
                    slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                    sx={compactFieldSx}
                  />
                ))}
              </Box>
            </Stack>
            {generalError ? <Alert severity="error" sx={settingsFlatAlertSx}>{generalError}</Alert> : null}
          </Stack>
        </SettingsSection>

        <SeasonPatternCard id="season-pattern" onSaved={() => outletContext?.reloadActiveSeason()} />

        <ProjectSettingsSchedulingSection
          id="scheduling"
          projectId={activeMembership.project_id}
          canEdit={isProjectAdmin}
        />

        <ProjectSettingsMembersSection
          currentUserId={user?.id}
          canManageMembers={canManageMembers}
          members={members}
          membersLoading={!membersLoaded}
          memberLoadError={memberLoadError}
          invitations={invitations}
          invitationLoadError={invitationLoadError}
          feedback={membersFeedback}
          onInvite={handleInvite}
          // The guest demo's backend rejects invitations; its project is single-person and temporary.
          canStartInvite={() => !blockInGuestDemo()}
          onChangeRole={(member, nextRole) => void handleMemberRoleChange(member, nextRole)}
          onRequestRemove={setPendingRemovalMember}
          onRevokeInvitation={(invitationId) => void handleRevoke(invitationId)}
        />

        <ProjectExportSection key={activeMembership.project_id} projectId={activeMembership.project_id} openHistory={outletContext?.openProjectHistory} />

        {isProjectAdmin ? (
          <SettingsSection
            id="delete-project"
            tone="danger"
            title={t('projectDelete.title')}
            description={t('projectDelete.restoreHint')}
          >
            {deleteError ? <Alert severity="error" sx={{ ...settingsFlatAlertSx, mb: 2 }}>{deleteError}</Alert> : null}
            <Button
              color="error"
              variant="outlined"
              onClick={() => setDeleteDialogOpen(true)}
              sx={settingsActionButtonSx}
            >
              {t('projectDelete.openButton')}
            </Button>
            {canQuickDeleteProjectInDev ? (
              <Box sx={{ mt: 2 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  {t('projectDelete.devQuickDescription')}
                </Typography>
                <Button
                  color="error"
                  variant="outlined"
                  startIcon={<DeleteOutlineIcon />}
                  onClick={() => void handleProjectDelete({ skipNameConfirmation: true })}
                  disabled={isDeletingProject}
                  sx={settingsActionButtonSx}
                >
                  {t('projectDelete.devQuickButton')}
                </Button>
              </Box>
            ) : null}
          </SettingsSection>
        ) : null}
      </SettingsLayout>

      <ConfirmationDialog
        open={pendingRemovalMember !== null}
        fullWidth
        title={t('removeDialogTitle')}
        message={t('removeDialogText', {
          email: pendingRemovalMember?.user_email ?? '',
          name: pendingRemovalMember?.user_display_name || t('memberDisplayFallback'),
        })}
        cancelLabel={t('removeDialogCancel')}
        confirmLabel={t('removeDialogConfirm')}
        onCancel={() => setPendingRemovalMember(null)}
        onConfirm={() => {
          if (pendingRemovalMember) {
            void handleRemoveMember(pendingRemovalMember.id);
          }
        }}
        messageTypographyProps={{ variant: 'body1' }}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
      />

      <Dialog open={deleteDialogOpen} onClose={handleDeleteDialogClose} fullWidth maxWidth="sm">
        <DialogTitle>{t('projectDelete.dialogTitle')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Typography>
              {t('projectDelete.dialogText')}
            </Typography>
            <Typography sx={{ fontWeight: 600 }}>
              {t('projectLabel', { name: activeMembership.project_name })}
            </Typography>
            <TextField
              label={t('projectDelete.confirmationLabel')}
              value={deleteConfirmationText}
              onChange={(event) => setDeleteConfirmationText(event.target.value)}
              disabled={isDeletingProject}
              sx={wideFieldSx}
              autoFocus
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDeleteDialogClose} disabled={isDeletingProject}>
            {t('projectDelete.cancel')}
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => void handleProjectDelete()}
            disabled={!canDeleteProject || isDeletingProject}
          >
            {t('projectDelete.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
