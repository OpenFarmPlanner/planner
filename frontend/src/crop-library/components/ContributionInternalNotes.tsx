import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import NoteAddOutlinedIcon from '@mui/icons-material/NoteAddOutlined';
import { AppTooltip } from '../../components/AppTooltip';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode, isGuestDemoRestrictedError } from '../../api/errors';
import type {
  ContributionInternalNote,
  ContributionInternalNotesPayload,
} from '../../api/types';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { formatDateTime } from '../../utils/dateFormat';
import DiscardChangesConfirmation from './DiscardChangesConfirmation';
import { useFocusAfterUpdate } from '../useFocusAfterUpdate';

const DEFAULT_MAX_LENGTH = 2000;

const FIELD_ERROR_KEYS: Readonly<Record<string, string>> = {
  message_required: 'library.internalNotes.errors.required',
  message_too_long: 'library.internalNotes.errors.tooLong',
  invalid_message: 'library.internalNotes.errors.invalid',
};

export interface ContributionInternalNotesProps {
  contributionId: number;
  disabled?: boolean;
  onCountChange?: (count: number) => void;
  /** Reports whether an unsaved note draft is present (#3352). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Lets the surrounding dialog return the focus to the text before it asks about it. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}

/**
 * Internal moderator-only notes on a contribution (#3166).
 *
 * Kept quiet on purpose (#3226): the lock icon and the visible "moderators
 * only" line tell it apart from the messages to the contributor, without color.
 * Render with `key={contributionId}` so switching contributions starts fresh.
 */
export default function ContributionInternalNotes({
  contributionId,
  disabled = false,
  onCountChange,
  onDirtyChange,
  inputRef,
}: ContributionInternalNotesProps) {
  const { t } = useTranslation(['crops', 'common']);
  const headingId = useId();
  const [payload, setPayload] = useState<ContributionInternalNotesPayload | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ContributionInternalNote | null>(null);

  const [discardOpen, setDiscardOpen] = useState(false);

  const ownInputRef = useRef<HTMLTextAreaElement>(null);
  const fieldRef = inputRef ?? ownInputRef;
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterUpdate = useFocusAfterUpdate(disabled || saving);
  const hasUnsavedDraft = Boolean(payload?.can_write) && draft.trim() !== '';

  useEffect(() => {
    onDirtyChange?.(hasUnsavedDraft);
  }, [hasUnsavedDraft, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const closeComposer = (): void => {
    focusAfterUpdate(() => addButtonRef.current);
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

  useEffect(() => {
    let cancelled = false;
    publicCropAPI.contributionInternalNotes(contributionId)
      .then(({ data }) => {
        if (cancelled) return;
        setPayload(data);
        setLoadError(false);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => { cancelled = true; };
  }, [contributionId, reloadToken]);

  const authorName = (note: ContributionInternalNote): string => {
    if (note.author_state === 'deleted') return t('library.internalNotes.deletedAccount');
    if (note.author_state === 'former_moderator') return t('library.internalNotes.formerModerator');
    if (note.author_label.trim()) return note.author_label.trim();
    if (typeof note.author_id === 'number') {
      return t('library.moderation.team.fallbackName', { id: note.author_id });
    }
    return t('library.internalNotes.formerModerator');
  };

  const applyPayload = (next: ContributionInternalNotesPayload): void => {
    setPayload(next);
    onCountChange?.(next.notes.length);
  };

  const handleError = (error: unknown, fallbackKey: string): void => {
    const code = extractApiErrorCode(error) ?? '';
    const maxLength = payload?.max_length || DEFAULT_MAX_LENGTH;
    if (FIELD_ERROR_KEYS[code]) {
      setFieldError(t(FIELD_ERROR_KEYS[code], { max: maxLength }));
      return;
    }
    if (code === 'contribution_notes_closed') {
      setReloadToken((value) => value + 1);
      showGlobalSnackbar({ message: t('library.internalNotes.closed'), severity: 'info' });
      return;
    }
    const message = isGuestDemoRestrictedError(error)
      ? t('common:guestDemo.restricted')
      : t(fallbackKey);
    showGlobalSnackbar({ message, severity: 'error' });
  };

  const save = async (): Promise<void> => {
    const body = draft.trim();
    if (!body) {
      setFieldError(t('library.internalNotes.errors.required'));
      return;
    }
    setSaving(true);
    try {
      const { data } = await publicCropAPI.addContributionInternalNote(contributionId, body);
      applyPayload(data);
      closeComposer();
      showGlobalSnackbar({ message: t('library.internalNotes.saved'), severity: 'success' });
    } catch (error) {
      handleError(error, 'library.internalNotes.saveError');
    } finally {
      setSaving(false);
    }
  };

  /** The delete button of the note, otherwise what is left to do in the section. */
  const focusNoteOrSection = (noteId: number | undefined): void => {
    focusAfterUpdate(() => (noteId === undefined ? undefined : deleteButtonRefs.current.get(noteId))
      ?? addButtonRef.current ?? fieldRef.current ?? headingRef.current);
  };

  const confirmDelete = async (note: ContributionInternalNote): Promise<void> => {
    const notes = payload?.notes ?? [];
    const index = notes.findIndex((item) => item.id === note.id);
    const neighbor = notes.slice(index + 1).find((item) => item.can_delete)
      ?? notes.slice(0, index).reverse().find((item) => item.can_delete);
    setPendingDelete(null);
    setSaving(true);
    try {
      const { data } = await publicCropAPI.deleteContributionInternalNote(contributionId, note.id);
      applyPayload(data);
      focusNoteOrSection(neighbor?.id);
      showGlobalSnackbar({ message: t('library.internalNotes.deleted'), severity: 'success' });
    } catch (error) {
      focusNoteOrSection(note.id);
      handleError(error, 'library.internalNotes.deleteError');
    } finally {
      setSaving(false);
    }
  };

  const busy = disabled || saving;
  const maxLength = payload?.max_length || DEFAULT_MAX_LENGTH;

  return (
    <Box data-testid="contribution-internal-notes">
      <Stack spacing={1}>
        <Box>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
            <LockOutlinedIcon fontSize="small" sx={{ color: 'text.secondary' }} aria-hidden="true" />
            <Typography component="h3" variant="subtitle2" id={headingId} ref={headingRef} tabIndex={-1}>
              {t('library.internalNotes.heading')}
            </Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {t('library.internalNotes.visibility')}
          </Typography>
        </Box>

        {loadError ? (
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
            {t('library.internalNotes.loadError')}
          </Alert>
        ) : null}
        {!payload ? (loadError ? null : (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 1 }}>
            <CircularProgress size={20} aria-label={t('library.internalNotes.heading')} />
          </Box>
        )) : loadError && !composerOpen ? null : (
          <>
            {payload.notes.length > 0 ? (
              <Stack component="ol" spacing={1} aria-labelledby={headingId} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {payload.notes.map((note) => (
                  <Box
                    key={note.id}
                    component="li"
                    data-testid="contribution-internal-note"
                    sx={{ p: 1.25, borderRadius: 1, bgcolor: 'action.hover' }}
                  >
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5, overflowWrap: 'anywhere' }}>
                        {t('library.contributionMessages.entryMeta', {
                          name: authorName(note),
                          date: formatDateTime(note.created_at),
                        })}
                      </Typography>
                      {note.can_delete ? (
                        <AppTooltip title={t('library.internalNotes.deleteLabel')}>
                          <Box component="span" sx={{ flexShrink: 0, mt: -0.5, mr: -0.5 }}>
                            <IconButton
                              ref={(element) => {
                                if (element) deleteButtonRefs.current.set(note.id, element);
                                else deleteButtonRefs.current.delete(note.id);
                              }}
                              size="small"
                              aria-label={t('library.internalNotes.deleteLabel')}
                              disabled={busy}
                              onClick={() => setPendingDelete(note)}
                              data-testid={`internal-note-delete-${note.id}`}
                            >
                              <DeleteOutlineOutlinedIcon fontSize="small" />
                            </IconButton>
                          </Box>
                        </AppTooltip>
                      ) : null}
                    </Stack>
                    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {note.body}
                    </Typography>
                  </Box>
                ))}
              </Stack>
            ) : !payload.can_write ? (
              <Typography variant="body2" color="text.secondary">
                {t('library.internalNotes.empty')}
              </Typography>
            ) : null}

            {!payload.can_write ? (
              <Typography variant="caption" color="text.secondary" data-testid="contribution-internal-notes-readonly">
                {t('library.internalNotes.readOnly')}
              </Typography>
            ) : composerOpen ? (
              <Stack spacing={1}>
                <TextField
                  label={t('library.internalNotes.fieldLabel')}
                  helperText={fieldError || t('library.internalNotes.helper')}
                  error={fieldError !== ''}
                  inputRef={fieldRef}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    if (fieldError) setFieldError('');
                  }}
                  size="small"
                  multiline
                  minRows={2}
                  fullWidth
                  autoFocus
                  disabled={busy}
                  slotProps={{ htmlInput: { maxLength, 'data-testid': 'contribution-internal-note-input' } }}
                />
                <Stack direction="row" spacing={1} useFlexGap sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <Button size="small" disabled={busy} onClick={cancelComposer}>
                    {t('common:actions.cancel')}
                  </Button>
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<LockOutlinedIcon fontSize="small" />}
                    disabled={busy}
                    onClick={() => { void save(); }}
                    data-testid="contribution-internal-note-save"
                  >
                    {t('library.internalNotes.save')}
                  </Button>
                </Stack>
              </Stack>
            ) : (
              <Box>
                <Button
                  ref={addButtonRef}
                  size="small"
                  variant="outlined"
                  startIcon={<NoteAddOutlinedIcon fontSize="small" />}
                  disabled={busy}
                  onClick={() => setComposerOpen(true)}
                  data-testid="contribution-internal-note-open"
                >
                  {t('library.internalNotes.add')}
                </Button>
              </Box>
            )}
          </>
        )}
      </Stack>

      <DiscardChangesConfirmation
        open={discardOpen}
        onKeep={() => setDiscardOpen(false)}
        onDiscard={() => {
          setDiscardOpen(false);
          closeComposer();
        }}
      />

      <ConfirmationDialog
        open={pendingDelete !== null}
        title={t('library.internalNotes.deleteTitle')}
        message={t('library.internalNotes.deleteMessage')}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('common:actions.delete')}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) void confirmDelete(pendingDelete);
        }}
      />
    </Box>
  );
}
