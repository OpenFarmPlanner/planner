import MoreVertIcon from '@mui/icons-material/MoreVert';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  Link,
  ListItemText,
  Menu,
  MenuItem,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import type { ProjectInvitationPayload, ProjectMemberPayload } from '../api/api';
import { GuestDemoNotice } from '../components/GuestDemoNotice';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import { SettingsSection, SettingsSubsection } from '../components/settings/SettingsSection';
import { settingsActionButtonSx, settingsFlatAlertSx } from '../components/settings/settingsStyles';
import { useTranslation } from '../i18n';
import { focusFirstInvalidField } from '../utils/formValidation';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { ProjectRolePermissionsOverview } from './ProjectRolePermissionsOverview';
import { EMAIL_PATTERN, memberInitials, type MembersFeedback, type ProjectRole } from './projectSettingsMembers';

interface ProjectSettingsMembersSectionProps {
  currentUserId: number | undefined;
  canManageMembers: boolean;
  members: ProjectMemberPayload[];
  membersLoading?: boolean;
  memberLoadError: string | null;
  invitations: ProjectInvitationPayload[];
  invitationLoadError: string | null;
  feedback: MembersFeedback | null;
  /** Returns true when the invitation was sent, so the form can reset. */
  onInvite: (email: string, role: ProjectRole) => Promise<boolean>;
  /** Returns false when the guest demo blocked the action. */
  canStartInvite: () => boolean;
  onChangeRole: (member: ProjectMemberPayload, role: ProjectRole) => void;
  onRequestRemove: (member: ProjectMemberPayload) => void;
  onRevokeInvitation: (invitationId: number) => void;
}

export function ProjectSettingsMembersSection({
  currentUserId,
  canManageMembers,
  members,
  membersLoading = false,
  memberLoadError,
  invitations,
  invitationLoadError,
  feedback,
  onInvite,
  canStartInvite,
  onChangeRole,
  onRequestRemove,
  onRevokeInvitation,
}: ProjectSettingsMembersSectionProps) {
  const { t } = useTranslation('projectInvitations');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ProjectRole>('member');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [invalidFocusSeq, setInvalidFocusSeq] = useState(0);
  const sendingRef = useRef(false);
  const emailFieldRef = useRef<HTMLDivElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; member: ProjectMemberPayload } | null>(null);
  const [overviewAnchor, setOverviewAnchor] = useState<HTMLElement | null>(null);

  const overviewId = useId();
  const inviteRoleDescriptionId = useId();
  const memberOptionLabelId = useId();
  const memberOptionDescId = useId();
  const adminOptionLabelId = useId();
  const adminOptionDescId = useId();
  const menuRoleLabelId = useId();
  const menuRoleDescId = useId();

  useEffect(() => {
    if (invalidFocusSeq === 0) {
      return;
    }
    focusFirstInvalidField([{ focusTarget: emailInputRef.current, scrollTarget: emailFieldRef.current }]);
  }, [invalidFocusSeq]);

  const pendingInvitations = invitations
    .filter((invitation) => invitation.resolved_status === 'pending')
    .sort((left, right) => new Date(right.expires_at).getTime() - new Date(left.expires_at).getTime());

  const handleInviteSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (sendingRef.current || !canStartInvite()) {
      return;
    }
    const trimmed = email.trim();
    if (!trimmed) {
      setEmailError(t('emailRequired'));
      setInvalidFocusSeq((seq) => seq + 1);
      return;
    }
    if (!EMAIL_PATTERN.test(trimmed)) {
      setEmailError(t('error.invalid_email'));
      setInvalidFocusSeq((seq) => seq + 1);
      return;
    }
    setEmailError(null);
    sendingRef.current = true;
    setSending(true);
    try {
      if (await onInvite(trimmed, role)) {
        setEmail('');
        setRole('member');
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const openMenu = (event: MouseEvent<HTMLElement>, member: ProjectMemberPayload): void => {
    setMenu({ anchor: event.currentTarget, member });
  };

  const runMenuAction = (action: (member: ProjectMemberPayload) => void): void => {
    if (menu) {
      action(menu.member);
    }
    setMenu(null);
  };

  const openOverview = (anchor: HTMLElement): void => {
    setOverviewAnchor(anchor);
  };

  const closeOverview = (): void => {
    const returnTarget = overviewAnchor;
    setOverviewAnchor(null);
    window.requestAnimationFrame(() => {
      if (returnTarget && returnTarget.isConnected) {
        returnTarget.focus();
      }
    });
  };

  const openOverviewFromMemberMenu = (): void => {
    const rowTrigger = menu?.anchor ?? null;
    setMenu(null);
    if (rowTrigger) {
      setOverviewAnchor(rowTrigger);
    }
  };

  const renderOverviewTrigger = () => (
    <Link
      component="button"
      type="button"
      variant="body2"
      underline="hover"
      aria-haspopup="dialog"
      aria-expanded={Boolean(overviewAnchor)}
      aria-controls={overviewAnchor ? overviewId : undefined}
      onClick={(event) => openOverview(event.currentTarget)}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        minHeight: { xs: 44, sm: 'auto' },
        px: { xs: 0.5, sm: 0 },
        mx: { xs: -0.5, sm: 0 },
        py: 0,
        borderRadius: 1,
        textAlign: 'start',
        fontWeight: 500,
        flexShrink: 0,
      }}
    >
      {t('roles.overviewButton')}
    </Link>
  );

  return (
    <SettingsSection id="members" title={t('membersSectionTitle')}>
      <Stack spacing={3} divider={<Divider />}>
        {feedback ? (
          <Alert severity={feedback.severity} sx={{ ...settingsFlatAlertSx, wordBreak: 'break-word' }}>
            {feedback.text}
          </Alert>
        ) : null}

        {canManageMembers ? (
          <SettingsSubsection title={t('inviteSectionTitle')}>
            <GuestDemoNotice messageKey="inviteMembers" />
            <Box
              component="form"
              noValidate
              onSubmit={(event) => void handleInviteSubmit(event)}
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) 180px auto' },
                columnGap: 1.5,
                rowGap: { xs: 1.5, sm: 0 },
                alignItems: { xs: 'stretch', sm: 'start' },
              }}
            >
              <TextField
                ref={emailFieldRef}
                inputRef={emailInputRef}
                label={t('emailLabel')}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setEmailError(null);
                }}
                error={emailError !== null}
                helperText={emailError ?? ' '}
                slotProps={{
                  formHelperText: {
                    sx: emailError === null ? { display: { xs: 'none', sm: 'block' } } : undefined,
                  },
                }}
                sx={{ minWidth: 0, gridColumn: { sm: 1 }, gridRow: { sm: 1 } }}
              />
              <FormControl sx={{ width: '100%', minWidth: 0, gridColumn: { sm: 2 }, gridRow: { sm: 1 } }}>
                <InputLabel id="project-invite-role-label">{t('roleLabel')}</InputLabel>
                <Select
                  fullWidth
                  labelId="project-invite-role-label"
                  label={t('roleLabel')}
                  value={role}
                  aria-describedby={inviteRoleDescriptionId}
                  renderValue={(selected) => (selected === 'admin' ? t('roleAdmin') : t('roleMember'))}
                  MenuProps={{ slotProps: { paper: { sx: { maxWidth: 320 } } } }}
                  onChange={(event) => setRole(event.target.value as ProjectRole)}
                >
                  <MenuItem
                    value="member"
                    aria-labelledby={memberOptionLabelId}
                    aria-describedby={memberOptionDescId}
                    sx={{ whiteSpace: 'normal', alignItems: 'flex-start', py: 1 }}
                  >
                    <ListItemText
                      primary={t('roleMember')}
                      secondary={t('roles.memberShort')}
                      slotProps={{
                        primary: { id: memberOptionLabelId, variant: 'body2', sx: { fontWeight: 600 } },
                        secondary: { id: memberOptionDescId, variant: 'caption' },
                      }}
                      sx={{ my: 0 }}
                    />
                  </MenuItem>
                  <MenuItem
                    value="admin"
                    aria-labelledby={adminOptionLabelId}
                    aria-describedby={adminOptionDescId}
                    sx={{ whiteSpace: 'normal', alignItems: 'flex-start', py: 1 }}
                  >
                    <ListItemText
                      primary={t('roleAdmin')}
                      secondary={t('roles.adminShort')}
                      slotProps={{
                        primary: { id: adminOptionLabelId, variant: 'body2', sx: { fontWeight: 600 } },
                        secondary: { id: adminOptionDescId, variant: 'caption' },
                      }}
                      sx={{ my: 0 }}
                    />
                  </MenuItem>
                </Select>
              </FormControl>
              <Box
                sx={{
                  gridColumn: { xs: 1, sm: '1 / -1' },
                  gridRow: { sm: 2 },
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'baseline',
                  columnGap: 1,
                  rowGap: 0.25,
                }}
              >
                <Typography id={inviteRoleDescriptionId} variant="body2" color="text.secondary">
                  {role === 'admin' ? t('roles.adminSummary') : t('roles.memberSummary')}
                </Typography>
                {renderOverviewTrigger()}
              </Box>
              <Button
                type="submit"
                variant="contained"
                disabled={sending}
                sx={{
                  ...settingsActionButtonSx,
                  minHeight: { xs: settingsActionButtonSx.minHeight, sm: 40 },
                  flexShrink: 0,
                  gridColumn: { sm: 3 },
                  gridRow: { sm: 1 },
                }}
              >
                {t('sendInvite')}
              </Button>
            </Box>
          </SettingsSubsection>
        ) : (
          <Alert severity="info" sx={settingsFlatAlertSx}>{t('memberManagementNoAccess')}</Alert>
        )}

        <SettingsSubsection
          title={t('membersCount', { count: members.length })}
          action={!canManageMembers ? renderOverviewTrigger() : undefined}
        >
          {memberLoadError ? <Alert severity="error" sx={settingsFlatAlertSx}>{memberLoadError}</Alert> : null}
          {membersLoading && !memberLoadError && members.length === 0 ? (
            <Stack
              aria-hidden="true"
              data-testid="members-loading-placeholder"
              direction="row"
              spacing={1.5}
              sx={{ alignItems: 'center', py: 1.5, minHeight: 44 }}
            >
              <Skeleton variant="circular" width={36} height={36} sx={{ flexShrink: 0 }} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Skeleton variant="text" width="35%" sx={{ fontSize: '1rem', lineHeight: '24px' }} />
                <Skeleton variant="text" width="50%" sx={{ fontSize: '0.875rem' }} />
              </Box>
              <Skeleton variant="text" width={56} sx={{ fontSize: '0.875rem', flexShrink: 0 }} />
              {canManageMembers ? <Box sx={{ width: 44, flexShrink: 0 }} /> : null}
            </Stack>
          ) : null}
          {!membersLoading && !memberLoadError && members.length === 0 ? (
            <Typography variant="body2" color="text.secondary">{t('membersEmpty')}</Typography>
          ) : null}
          {!memberLoadError && members.length > 0 ? (
            <Stack component="ul" divider={<Divider component="li" aria-hidden="true" />} sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {members.map((member) => {
                const isCurrentUser = member.user === currentUserId;
                const displayName = member.user_display_name.trim() || member.user_email || t('memberDisplayFallback');
                const showEmail = Boolean(member.user_email) && member.user_email !== displayName;
                const showMenu = canManageMembers && !isCurrentUser;
                return (
                  <Stack
                    component="li"
                    key={member.id}
                    direction="row"
                    spacing={1.5}
                    sx={{ alignItems: 'center', py: 1.5, minHeight: 44 }}
                  >
                    <Avatar aria-hidden="true" sx={{ width: 36, height: 36, fontSize: '0.875rem', bgcolor: 'primary.main' }}>
                      {memberInitials(displayName)}
                    </Avatar>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
                        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{displayName}</Typography>
                        {isCurrentUser ? <Chip label={t('memberYou')} size="small" /> : null}
                      </Stack>
                      {showEmail ? (
                        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                          {member.user_email}
                        </Typography>
                      ) : null}
                    </Box>
                    <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
                      {member.role === 'admin' ? t('roleAdmin') : t('roleMember')}
                    </Typography>
                    {showMenu ? (
                      <IconButton
                        aria-label={t('memberActions', { name: displayName })}
                        aria-haspopup="menu"
                        onClick={(event) => openMenu(event, member)}
                        sx={{ width: 44, height: 44, flexShrink: 0 }}
                      >
                        <MoreVertIcon />
                      </IconButton>
                    ) : (
                      // Keeps the role column aligned with rows that have a menu.
                      canManageMembers ? <Box aria-hidden="true" sx={{ width: 44, flexShrink: 0 }} /> : null
                    )}
                  </Stack>
                );
              })}
            </Stack>
          ) : null}
          <Menu
            anchorEl={menu?.anchor ?? null}
            open={menu !== null}
            onClose={() => setMenu(null)}
            slotProps={{ paper: { sx: { maxWidth: 320 } } }}
          >
            {menu?.member.role === 'admin' ? (
              <MenuItem
                aria-labelledby={menuRoleLabelId}
                aria-describedby={menuRoleDescId}
                sx={{ minHeight: 44, whiteSpace: 'normal', alignItems: 'flex-start', py: 1 }}
                onClick={() => runMenuAction((member) => onChangeRole(member, 'member'))}
              >
                <ListItemText
                  primary={t('makeMember')}
                  secondary={t('roles.memberShort')}
                  slotProps={{
                    primary: { id: menuRoleLabelId, variant: 'body2' },
                    secondary: { id: menuRoleDescId, variant: 'caption' },
                  }}
                  sx={{ my: 0 }}
                />
              </MenuItem>
            ) : (
              <MenuItem
                aria-labelledby={menuRoleLabelId}
                aria-describedby={menuRoleDescId}
                sx={{ minHeight: 44, whiteSpace: 'normal', alignItems: 'flex-start', py: 1 }}
                onClick={() => runMenuAction((member) => onChangeRole(member, 'admin'))}
              >
                <ListItemText
                  primary={t('makeAdmin')}
                  secondary={t('roles.adminShort')}
                  slotProps={{
                    primary: { id: menuRoleLabelId, variant: 'body2' },
                    secondary: { id: menuRoleDescId, variant: 'caption' },
                  }}
                  sx={{ my: 0 }}
                />
              </MenuItem>
            )}
            <MenuItem sx={{ minHeight: 44 }} onClick={openOverviewFromMemberMenu}>
              {t('roles.overviewButton')}
            </MenuItem>
            <Divider />
            <MenuItem sx={{ minHeight: 44, color: 'error.main' }} onClick={() => runMenuAction(onRequestRemove)}>
              {t('removeMember')}
            </MenuItem>
          </Menu>
        </SettingsSubsection>

        {canManageMembers ? (
          <SettingsSubsection title={t('listTitle')}>
            {invitationLoadError ? <Alert severity="error" sx={settingsFlatAlertSx}>{invitationLoadError}</Alert> : null}
            {!invitationLoadError && pendingInvitations.length === 0 ? (
              <Typography variant="body2" color="text.secondary">{t('listEmpty')}</Typography>
            ) : null}
            {!invitationLoadError && pendingInvitations.length > 0 ? (
              <Stack component="ul" divider={<Divider component="li" aria-hidden="true" />} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {pendingInvitations.map((invitation) => (
                  <Stack
                    component="li"
                    key={invitation.id}
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    sx={{ alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', py: 1.5 }}
                  >
                    <Box sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{invitation.email}</Typography>
                      <Typography variant="body2" color="text.secondary">
                        {t('expiresAt', { date: new Date(invitation.expires_at).toLocaleString(getActiveFormattingLocale()) })}
                        {' · '}
                        {invitation.role === 'admin' ? t('roleAdmin') : t('roleMember')}
                      </Typography>
                    </Box>
                    <Button
                      variant="outlined"
                      color="error"
                      onClick={() => onRevokeInvitation(invitation.id)}
                      sx={{ ...settingsActionButtonSx, flexShrink: 0 }}
                    >
                      {t('revoke')}
                    </Button>
                  </Stack>
                ))}
              </Stack>
            ) : null}
          </SettingsSubsection>
        ) : null}
      </Stack>

      <ProjectRolePermissionsOverview
        open={Boolean(overviewAnchor)}
        anchorEl={overviewAnchor}
        id={overviewId}
        onClose={closeOverview}
      />
    </SettingsSection>
  );
}
