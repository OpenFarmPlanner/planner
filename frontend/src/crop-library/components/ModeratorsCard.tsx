import { type FormEvent, memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import PersonAddAltOutlinedIcon from '@mui/icons-material/PersonAddAltOutlined';
import { publicLibraryModeratorAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  PublicLibraryModerator,
  PublicLibraryModeratorInvitation,
  PublicLibraryModeratorOverview,
  PublicLibraryModeratorRoleEvent,
} from '../../api/types';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';
import { formatModerationLanguages } from '../moderatorRole';
import { focusFirstInvalidField } from '../../utils/formValidation';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';

const prefix = 'library.moderation.moderators';

/** API error codes of an invitation, shown at the email field. */
const INVITE_ERROR_KEYS: Record<string, string> = {
  moderator_invite_unknown_email: `${prefix}.invite.errors.unknownEmail`,
  moderator_invite_inactive_account: `${prefix}.invite.errors.inactiveAccount`,
  moderator_invite_demo_account: `${prefix}.invite.errors.demoAccount`,
  moderator_invite_already_moderator: `${prefix}.invite.errors.alreadyModerator`,
  moderator_invite_already_invited: `${prefix}.invite.errors.alreadyInvited`,
  moderator_invite_request_pending: `${prefix}.invite.errors.requestPending`,
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const rowSx = {
  display: 'flex',
  flexDirection: { xs: 'column', sm: 'row' },
  alignItems: { xs: 'flex-start', sm: 'center' },
  justifyContent: 'space-between',
  gap: 1,
  py: 1,
  borderTop: 1,
  borderColor: 'divider',
} as const;

const rowTextSx = { minWidth: 0, overflowWrap: 'anywhere' } as const;

function InviteDialog({ open, onClose, onInvited }: {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
}) {
  const { t } = useTranslation('crops');
  const [email, setEmail] = useState('');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  const fail = (key: string): void => {
    setErrorKey(key);
    focusFirstInvalidField([inputRef.current]);
  };

  const close = (): void => {
    if (submittingRef.current) return;
    setEmail('');
    setErrorKey(null);
    onClose();
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submittingRef.current) return;
    const address = email.trim();
    if (!EMAIL_PATTERN.test(address)) {
      fail(`${prefix}.invite.errors.${address ? 'invalidEmail' : 'emailRequired'}`);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setErrorKey(null);
    try {
      await publicLibraryModeratorAPI.invite(address);
      submittingRef.current = false;
      showGlobalSnackbar({ message: t(`${prefix}.invite.success`), severity: 'success' });
      close();
      onInvited();
    } catch (error) {
      fail(INVITE_ERROR_KEYS[extractApiErrorCode(error) ?? ''] ?? `${prefix}.invite.errors.failed`);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="xs">
      <Box component="form" noValidate onSubmit={(event: FormEvent) => void submit(event)}>
        <DialogTitle>{t(`${prefix}.invite.title`)}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            margin="dense"
            type="email"
            label={t(`${prefix}.invite.email`)}
            value={email}
            onChange={(event) => { setEmail(event.target.value); setErrorKey(null); }}
            error={errorKey !== null}
            helperText={errorKey ? t(errorKey) : t(`${prefix}.invite.hint`)}
            inputRef={inputRef}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>{t('library.moderation.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={submitting}>
            {t(`${prefix}.invite.submit`)}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function RoleRecord({ formatDate, reloadToken }: {
  formatDate: (value?: string | null) => string;
  reloadToken: number;
}) {
  const { t } = useTranslation('crops');
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<PublicLibraryModeratorRoleEvent[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [retry, setRetry] = useState(0);

  // A change on the card starts the record over at its newest entries.
  const [shownToken, setShownToken] = useState(reloadToken);
  if (shownToken !== reloadToken) {
    setShownToken(reloadToken);
    setPage(1);
  }

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    publicLibraryModeratorAPI.roleEvents(page)
      .then(({ data }) => {
        if (cancelled) return;
        setEvents((previous) => (page === 1 ? data.results : [...previous, ...data.results]));
        setHasMore(Boolean(data.next));
        setState('ready');
      })
      .catch(() => { if (!cancelled) setState('failed'); });
    return () => { cancelled = true; };
  }, [open, page, reloadToken, retry]);

  return (
    <Box sx={{ mt: 1.5 }}>
      <Button size="small" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {t(open ? `${prefix}.record.hide` : `${prefix}.record.show`)}
      </Button>
      <Collapse in={open} unmountOnExit>
        {state === 'failed' ? (
          <Alert
            severity="error"
            action={(
              <Button color="inherit" size="small" onClick={() => { setState('loading'); setRetry((value) => value + 1); }}>
                {t('common:runtime.retryAction')}
              </Button>
            )}
          >
            {t(`${prefix}.loadError`)}
          </Alert>
        ) : state === 'loading' ? (
          <CircularProgress size={24} aria-label={t('common:messages.loading')} />
        ) : events.length === 0 ? (
          <Typography color="text.secondary">{t(`${prefix}.record.empty`)}</Typography>
        ) : (
          <Box component="ul" sx={{ m: 0, pl: 3 }} aria-label={t(`${prefix}.record.title`)}>
            {events.map((event) => (
              <Typography component="li" variant="body2" key={event.id} sx={rowTextSx}>
                {formatDate(event.created_at)}
                {' · '}
                {t(`${prefix}.record.actions.${event.action}`, {
                  user: event.user_label,
                  actor: event.actor_label || t(`${prefix}.record.deletedAccount`),
                  interpolation: { escapeValue: false },
                })}
              </Typography>
            ))}
          </Box>
        )}
        {hasMore && state === 'ready' ? (
          <Button size="small" onClick={() => setPage((value) => value + 1)}>
            {t(`${prefix}.record.more`)}
          </Button>
        ) : null}
      </Collapse>
    </Box>
  );
}

/**
 * The library admins' list of moderators and open invitations (#2923).
 */
function ModeratorsCard({ formatDate, refreshToken }: {
  formatDate: (value?: string | null) => string;
  /** Bumped by the page after a decision elsewhere, such as an approved request. */
  refreshToken: number;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const [overview, setOverview] = useState<PublicLibraryModeratorOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removal, setRemoval] = useState<PublicLibraryModerator | null>(null);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback((): Promise<void> => {
    const seq = ++loadSeqRef.current;
    return publicLibraryModeratorAPI.overview()
      .then(({ data }) => {
        if (seq !== loadSeqRef.current) return;
        setOverview(data);
        setFailed(false);
      })
      .catch(() => { if (seq === loadSeqRef.current) setFailed(true); });
  }, []);

  useEffect(() => { void load(); }, [load, refreshToken, reloadToken]);

  const reload = (): void => setReloadToken((value) => value + 1);

  const change = async (request: () => Promise<unknown>, successKey: string): Promise<void> => {
    setBusy(true);
    try {
      await request();
      showGlobalSnackbar({ message: t(successKey), severity: 'success' });
    } catch {
      showGlobalSnackbar({ message: t('library.moderation.actionError'), severity: 'error' });
    } finally {
      // The changed row is gone, so focus goes to the card.
      headingRef.current?.focus({ preventScroll: true });
      setBusy(false);
      reload();
    }
  };

  const invitationRow = (invitation: PublicLibraryModeratorInvitation) => (
    <Box component="li" key={invitation.id} sx={rowSx}>
      <Box sx={rowTextSx}>
        <Typography variant="body2">{invitation.user_label}</Typography>
        <Typography variant="caption" color="text.secondary" component="p">
          {invitation.user_label === invitation.email ? null : `${invitation.email} · `}
          {t(`${prefix}.invitedOn`, {
            date: formatDate(invitation.created_at),
            actor: invitation.invited_by_label || t(`${prefix}.record.deletedAccount`),
            interpolation: { escapeValue: false },
          })}
        </Typography>
      </Box>
      <Button
        size="small"
        variant="outlined"
        disabled={busy}
        onClick={() => void change(
          () => publicLibraryModeratorAPI.withdrawInvitation(invitation.id),
          `${prefix}.withdrawSuccess`,
        )}
        aria-label={t(`${prefix}.withdrawFor`, { user: invitation.user_label, interpolation: { escapeValue: false } })}
      >
        {t(`${prefix}.withdraw`)}
      </Button>
    </Box>
  );

  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}>
      <Stack
        direction="row"
        sx={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1.5 }}
      >
        <Typography ref={headingRef} component="h2" variant="h6" tabIndex={-1}>
          {t(`${prefix}.title`)}
        </Typography>
        <Button variant="contained" startIcon={<PersonAddAltOutlinedIcon />} onClick={() => setInviteOpen(true)}>
          {t(`${prefix}.invite.action`)}
        </Button>
      </Stack>
      {failed ? (
        <Alert
          severity="error"
          action={<Button color="inherit" size="small" onClick={reload}>{t('common:runtime.retryAction')}</Button>}
        >
          {t(`${prefix}.loadError`)}
        </Alert>
      ) : null}
      {overview === null ? (
        failed ? null : <CircularProgress size={24} aria-label={t('common:messages.loading')} />
      ) : (
        <>
          <Box component="ul" aria-label={t(`${prefix}.title`)} sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {overview.moderators.map((moderator) => {
              const languageLabel = formatModerationLanguages(
                moderator.languages,
                i18n.resolvedLanguage ?? i18n.language,
              );
              const teamName = (moderator.team_name ?? '').trim();
              const showTeamName = Boolean(teamName && teamName !== moderator.user_label);
              const secondaryParts = [
                moderator.user_label === moderator.email ? '' : moderator.email,
                showTeamName ? t('library.moderation.moderators.teamNameValue', { name: teamName }) : '',
                languageLabel,
              ].filter(Boolean);
              return (
                <Box component="li" key={moderator.user_id} sx={rowSx}>
                  <Box sx={rowTextSx}>
                    <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
                      <Typography variant="body2">{moderator.user_label}</Typography>
                      {moderator.is_admin ? <Chip size="small" label={t(`${prefix}.admin`)} /> : null}
                    </Stack>
                    {secondaryParts.length > 0 ? (
                      <Typography variant="caption" color="text.secondary" component="p">
                        {secondaryParts.join(' · ')}
                      </Typography>
                    ) : null}
                  </Box>
                  {moderator.is_admin ? null : (
                    <Button
                      size="small"
                      variant="outlined"
                      color="error"
                      disabled={busy}
                      onClick={() => setRemoval(moderator)}
                      aria-label={t(`${prefix}.removeFor`, { user: moderator.user_label, interpolation: { escapeValue: false } })}
                    >
                      {t(`${prefix}.remove`)}
                    </Button>
                  )}
                </Box>
              );
            })}
          </Box>
          {overview.invitations.length > 0 ? (
            <>
              <Typography component="h3" variant="subtitle1" sx={{ mt: 2, mb: 0.5 }}>
                {t(`${prefix}.invitationsTitle`)}
              </Typography>
              <Box component="ul" aria-label={t(`${prefix}.invitationsTitle`)} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {overview.invitations.map(invitationRow)}
              </Box>
            </>
          ) : null}
        </>
      )}
      <RoleRecord formatDate={formatDate} reloadToken={reloadToken + refreshToken} />
      <InviteDialog open={inviteOpen} onClose={() => setInviteOpen(false)} onInvited={reload} />
      <ConfirmationDialog
        open={removal !== null}
        title={t(`${prefix}.removeTitle`)}
        message={t(`${prefix}.removeMessage`, {
          user: removal?.user_label ?? '', interpolation: { escapeValue: false },
        })}
        cancelLabel={t('library.moderation.cancel')}
        confirmLabel={t(`${prefix}.remove`)}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
        onCancel={() => setRemoval(null)}
        onConfirm={() => {
          if (!removal) return;
          const userId = removal.user_id;
          setRemoval(null);
          void change(() => publicLibraryModeratorAPI.remove(userId), `${prefix}.removeSuccess`);
        }}
      />
    </Paper>
  );
}

export default memo(ModeratorsCard);
