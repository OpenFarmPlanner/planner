import { useCallback, useContext, useEffect, useId, useRef, useState, type RefObject } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import DoneAllOutlinedIcon from '@mui/icons-material/DoneAllOutlined';
import HelpOutlineOutlinedIcon from '@mui/icons-material/HelpOutlineOutlined';
import ReplyOutlinedIcon from '@mui/icons-material/ReplyOutlined';
import SendOutlinedIcon from '@mui/icons-material/SendOutlined';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode, isGuestDemoRestrictedError } from '../../api/errors';
import type {
  ContributionMessageEntry,
  ContributorMessageThread,
  ModeratorMessageThread,
} from '../../api/types';
import { AuthContext } from '../../auth/authContextShared';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';
import ContributionDecisionSummary from './ContributionDecisionSummary';
import DiscardChangesConfirmation from './DiscardChangesConfirmation';
import { useFocusAfterUpdate } from '../useFocusAfterUpdate';
import { formatDateTime } from '../../utils/dateFormat';

/** The backend's bound for one message (#2753); the thread payload repeats it. */
const DEFAULT_MAX_LENGTH = 2000;

/** Refusals that mean the contribution changed since the thread was loaded. */
const STATE_CHANGED_CODES: ReadonlySet<string> = new Set([
  'contribution_messages_closed',
  'contribution_reply_not_available',
  'contribution_reply_limit_reached',
]);

/** Field errors of the message text, keyed by the backend's code. */
const FIELD_ERROR_KEYS: Readonly<Record<string, string>> = {
  message_required: 'library.contributionMessages.errors.required',
  message_too_long: 'library.contributionMessages.errors.tooLong',
  invalid_message: 'library.contributionMessages.errors.invalid',
};

type Thread = ContributorMessageThread | ModeratorMessageThread;

export type ContributionMessageThreadProps = {
  contributionId: number;
  /** Disables writing while the surrounding dialog is busy. */
  disabled?: boolean;
  /** Whether the decision is part of the list; off where the dialog already shows it. */
  showDecision?: boolean;
  /** Reports whether an unsent message draft is present (#3352). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Lets the surrounding dialog return the focus to the text before it asks about it. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
} & (
  | { role: 'contributor'; onChanged?: (thread: ContributorMessageThread) => void }
  | { role: 'moderator'; onChanged?: (thread: ModeratorMessageThread) => void }
);

function isModeratorThread(thread: Thread): thread is ModeratorMessageThread {
  return 'can_send' in thread;
}

/**
 * The conversation on one crop-library contribution (#2753): the contributor
 * and the moderators only, in time order, with the decision at its place.
 * Message texts are shown verbatim as plain text and never translated.
 * Render it with `key={contributionId}` so another contribution starts fresh.
 */
export default function ContributionMessageThread(props: ContributionMessageThreadProps) {
  const { contributionId, role, disabled = false, showDecision = true, onDirtyChange, inputRef } = props;
  const { t } = useTranslation('crops');
  const auth = useContext(AuthContext);
  const moderatorSenderName = auth?.user?.public_display_name?.trim() || t('library.contributionMessages.moderators');
  const headingId = useId();
  const [thread, setThread] = useState<Thread | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [sending, setSending] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const ownInputRef = useRef<HTMLTextAreaElement>(null);
  const fieldRef = inputRef ?? ownInputRef;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const markDoneButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterUpdate = useFocusAfterUpdate(disabled || sending);

  const canWriteThread = thread
    ? (isModeratorThread(thread) ? thread.can_send : thread.can_reply)
    : false;
  const hasUnsavedDraft = canWriteThread && draft.trim() !== '';

  useEffect(() => {
    onDirtyChange?.(hasUnsavedDraft);
  }, [hasUnsavedDraft, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const notifyChanged = useCallback((next: Thread): void => {
    if (props.role === 'moderator' && isModeratorThread(next)) props.onChanged?.(next);
    if (props.role === 'contributor' && !isModeratorThread(next)) props.onChanged?.(next);
  }, [props]);

  useEffect(() => {
    let cancelled = false;
    const request = role === 'moderator'
      ? publicCropAPI.moderatorContributionMessages(contributionId)
      : publicCropAPI.myContributionMessages(contributionId);
    request
      .then(({ data }) => {
        if (!cancelled) setThread(data);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => { cancelled = true; };
  }, [contributionId, role, reloadToken]);

  const authorName = (entry: ContributionMessageEntry): string => {
    if (entry.kind === 'decision') return t('library.contributions.moderatorCommentLabel');
    if (entry.is_self) return t('library.contributionMessages.ownMessage');
    if (entry.author_role === 'moderator') {
      return entry.author_label || t('library.contributionMessages.moderators');
    }
    if (role === 'moderator') {
      return formatModeratedContributorLabel(t, entry.author_label, entry.author_id);
    }
    return entry.author_label || t('library.anonymousAuthor');
  };

  // A failed reload must not hide an open field with its text.
  const loadErrorAlert = loadError ? (
    <Alert
      severity="error"
      action={(
        <Button
          color="inherit"
          size="small"
          onClick={() => {
            setLoadError(false);
            setReloadToken((value) => value + 1);
          }}
        >
          {t('common:runtime.retryAction')}
        </Button>
      )}
    >
      {t('library.contributionMessages.loadError')}
    </Alert>
  ) : null;
  if (loadErrorAlert && !(thread && composerOpen)) return loadErrorAlert;
  if (!thread) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 1 }}>
        <CircularProgress size={20} aria-label={t('library.contributionMessages.heading')} />
      </Box>
    );
  }

  const isModerator = isModeratorThread(thread);
  const canWrite = canWriteThread;
  const limitReached = !isModerator && thread.reply_unavailable_reason === 'limit_reached';
  const canMarkDone = isModerator && thread.has_unhandled_reply;
  const maxLength = thread.max_length || DEFAULT_MAX_LENGTH;
  const asksQuestion = isModerator && thread.status === 'pending';
  const openLabel = asksQuestion ? t('library.contributionMessages.ask') : t('library.contributionMessages.reply');
  const fieldLabel = isModerator
    ? (asksQuestion ? t('library.contributionMessages.askLabel') : t('library.contributionMessages.answerLabel'))
    : t('library.contributionMessages.replyLabel');
  const sendLabel = asksQuestion
    ? t('library.contributionMessages.sendQuestion')
    : t('library.contributionMessages.sendReply');
  const helper = isModerator
    ? t('library.contributionMessages.moderatorHelper')
    : t('library.contributionMessages.replyHelper');

  const entries = showDecision
    ? thread.entries
    : thread.entries.filter((entry) => entry.kind !== 'decision');
  if (entries.length === 0 && !canWrite && !canMarkDone) return null;

  /** The button that opens the field, or the heading where there is none anymore. */
  const focusOpenButton = (): void => {
    focusAfterUpdate(() => openButtonRef.current ?? headingRef.current);
  };

  const closeComposer = (): void => {
    focusOpenButton();
    setComposerOpen(false);
    setDraft('');
    setFieldError('');
  };

  const cancelComposer = (): void => {
    if (draft.trim() === '') {
      closeComposer();
      return;
    }
    // The confirmation hands the focus back to whatever held it when it opened.
    fieldRef.current?.focus();
    setDiscardOpen(true);
  };

  const applyThread = (next: Thread): void => {
    setThread(next);
    notifyChanged(next);
  };

  const handleError = (error: unknown, fallbackKey: string): void => {
    const code = extractApiErrorCode(error) ?? '';
    if (FIELD_ERROR_KEYS[code]) {
      setFieldError(t(FIELD_ERROR_KEYS[code], { max: maxLength }));
      return;
    }
    if (STATE_CHANGED_CODES.has(code)) {
      setReloadToken((value) => value + 1);
      showGlobalSnackbar({ message: t('library.contributionMessages.changed'), severity: 'info' });
      return;
    }
    const message = isGuestDemoRestrictedError(error)
      ? t('common:guestDemo.restricted')
      : code === 'library_contributions_disabled'
        ? t('library.contributionErrors.disabled')
        : t(fallbackKey);
    showGlobalSnackbar({ message, severity: 'error' });
  };

  const send = async (): Promise<void> => {
    const body = draft.trim();
    if (!body) {
      setFieldError(t('library.contributionMessages.errors.required'));
      return;
    }
    setSending(true);
    try {
      const { data } = isModerator
        ? await publicCropAPI.sendModeratorContributionMessage(contributionId, body)
        : await publicCropAPI.sendContributionReply(contributionId, body);
      applyThread(data);
      closeComposer();
      showGlobalSnackbar({ message: t('library.contributionMessages.sent'), severity: 'success' });
    } catch (error) {
      focusAfterUpdate(() => sendButtonRef.current ?? openButtonRef.current ?? headingRef.current);
      handleError(error, 'library.contributionMessages.sendError');
    } finally {
      setSending(false);
    }
  };

  const markDone = async (): Promise<void> => {
    setSending(true);
    try {
      const { data } = await publicCropAPI.markContributionRepliesDone(contributionId);
      applyThread(data);
      focusOpenButton();
      showGlobalSnackbar({ message: t('library.contributionMessages.markedDone'), severity: 'success' });
    } catch (error) {
      focusAfterUpdate(() => markDoneButtonRef.current ?? headingRef.current);
      handleError(error, 'library.contributionMessages.markDoneError');
    } finally {
      setSending(false);
    }
  };

  const busy = disabled || sending;

  return (
    <Stack spacing={1} data-testid="contribution-messages">
      <Typography component="h3" variant="subtitle2" id={headingId} ref={headingRef} tabIndex={-1}>
        {t('library.contributionMessages.heading')}
      </Typography>
      {loadErrorAlert}
      {entries.length > 0 ? (
        <Stack component="ol" spacing={1} aria-labelledby={headingId} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {entries.map((entry) => (
            <Paper
              key={entry.kind === 'decision' ? `decision-${entry.created_at}` : entry.id}
              component="li"
              variant="outlined"
              data-testid={entry.kind === 'decision' ? 'contribution-moderator-comment' : 'contribution-message'}
              sx={{
                p: 1.5,
                borderRadius: 1,
                bgcolor: entry.author_role === 'moderator' ? 'action.hover' : 'background.paper',
              }}
            >
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                {t('library.contributionMessages.entryMeta', {
                  name: authorName(entry),
                  date: formatDateTime(entry.created_at),
                })}
              </Typography>
              {entry.kind === 'decision' ? (
                <ContributionDecisionSummary status={entry.status} groups={entry.groups} note={entry.body} />
              ) : (
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {entry.body}
                </Typography>
              )}
            </Paper>
          ))}
        </Stack>
      ) : null}
      {limitReached ? (
        <Typography variant="body2" color="text.secondary" data-testid="contribution-reply-limit">
          {t('library.contributionMessages.limitReached')}
        </Typography>
      ) : null}
      {canWrite && composerOpen ? (
        <Stack spacing={1}>
          {isModerator ? (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ overflowWrap: 'anywhere' }}
              data-testid="contribution-message-sender-name"
            >
              {t('library.contributionMessages.shownAs', { name: moderatorSenderName })}
            </Typography>
          ) : null}
          <TextField
            label={fieldLabel}
            helperText={fieldError || helper}
            error={fieldError !== ''}
            inputRef={fieldRef}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (fieldError) setFieldError('');
            }}
            size="small"
            multiline
            minRows={3}
            fullWidth
            autoFocus
            disabled={busy}
            slotProps={{ htmlInput: { maxLength, 'data-testid': 'contribution-message-input' } }}
          />
          <Stack direction="row" spacing={1} useFlexGap sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <Button size="small" disabled={busy} onClick={cancelComposer}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              ref={sendButtonRef}
              size="small"
              variant="contained"
              startIcon={<SendOutlinedIcon fontSize="small" />}
              disabled={busy}
              onClick={() => { void send(); }}
              data-testid="contribution-message-send"
            >
              {sendLabel}
            </Button>
          </Stack>
        </Stack>
      ) : null}
      {(canWrite && !composerOpen) || canMarkDone ? (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {canWrite && !composerOpen ? (
            <Button
              ref={openButtonRef}
              size="small"
              variant="outlined"
              startIcon={asksQuestion
                ? <HelpOutlineOutlinedIcon fontSize="small" />
                : <ReplyOutlinedIcon fontSize="small" />}
              disabled={busy}
              onClick={() => setComposerOpen(true)}
              data-testid="contribution-message-open"
            >
              {openLabel}
            </Button>
          ) : null}
          {canMarkDone ? (
            <Button
              ref={markDoneButtonRef}
              size="small"
              startIcon={<DoneAllOutlinedIcon fontSize="small" />}
              disabled={busy}
              onClick={() => { void markDone(); }}
              data-testid="contribution-message-mark-done"
            >
              {t('library.contributionMessages.markDone')}
            </Button>
          ) : null}
        </Stack>
      ) : null}
      <DiscardChangesConfirmation
        open={discardOpen}
        onKeep={() => setDiscardOpen(false)}
        onDiscard={() => {
          setDiscardOpen(false);
          closeComposer();
        }}
      />
    </Stack>
  );
}
