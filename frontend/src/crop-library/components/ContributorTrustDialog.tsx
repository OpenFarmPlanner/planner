import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type { ContributorTrustDetail, ContributorTrustLevel } from '../../api/types';
import { useTranslation } from '../../i18n';
import { focusFirstInvalidField } from '../../utils/formValidation';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';
import { ContributorTrustChip } from './ContributorTrustChip';

export const TRUST_REASON_MAX_LENGTH = 500;
const TRUST_LEVELS: readonly ContributorTrustLevel[] = [
  'new', 'established', 'review_required', 'contributions_disabled',
];
const COUNTED_STATUSES = ['pending', 'live', 'approved', 'partially_approved', 'rejected', 'reverted'] as const;
const KNOWN_ERRORS = new Set([
  'trust_level_changed', 'trust_decision_changed', 'trust_level_unchanged', 'trust_reason_unchanged', 'trust_reason_required',
  'trust_reason_too_long', 'cannot_change_own_trust', 'trust_change_forbidden',
]);

export interface TrustReasonFieldProps {
  value: string;
  onChange: (value: string) => void;
  error: boolean;
  disabled: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  containerRef: RefObject<HTMLDivElement | null>;
}

/** Shared moderation reason field that keeps the moderation hint visible in normal color alongside errors (#2711). */
export function TrustReasonField({
  value,
  onChange,
  error,
  disabled,
  inputRef,
  containerRef,
}: TrustReasonFieldProps) {
  const { t } = useTranslation(['crops']);
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <Box ref={containerRef}>
      <TextField
        id={inputId}
        inputRef={inputRef}
        label={t('library.moderation.trust.reason')}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        error={error}
        disabled={disabled}
        size="small"
        multiline
        minRows={2}
        required
        fullWidth
        slotProps={{
          htmlInput: {
            maxLength: TRUST_REASON_MAX_LENGTH,
            'aria-describedby': error ? `${errorId} ${hintId}` : hintId,
          },
        }}
      />
      {error ? (
        <FormHelperText id={errorId} error sx={{ mx: 1.75 }}>
          {t('library.moderation.trust.errors.trust_reason_required')}
        </FormHelperText>
      ) : null}
      <FormHelperText id={hintId} sx={{ mx: 1.75 }}>
        {t('library.moderation.trust.reasonHint')}
      </FormHelperText>
    </Box>
  );
}

export interface ContributorTrustDialogProps {
  userId: number;
  formatDate: (value?: string | null) => string;
  onClose: () => void;
  onChanged?: () => void;
}

/**
 * A moderator's reversible trust decision on one contributor (#2419). Takes
 * effect on the contributor's next contribution; every change needs a reason
 * and is kept in the history shown here. Keeping the current level replaces
 * the current reason (#2531); replaced entries expire after six months.
 * Trust never makes anyone a moderator.
 */
export default function ContributorTrustDialog({
  userId,
  formatDate,
  onClose,
  onChanged,
}: ContributorTrustDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const levelLabelId = useId();
  const levelErrorId = `${levelLabelId}-error`;
  const prefix = 'library.moderation.trust';
  const [detail, setDetail] = useState<ContributorTrustDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [level, setLevel] = useState<ContributorTrustLevel>('new');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [levelError, setLevelError] = useState(false);
  const [reasonError, setReasonError] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'level' | 'reason';
  } | null>(null);

  const savingRef = useRef(false);
  const levelControlRef = useRef<HTMLDivElement | null>(null);
  const reasonFieldRef = useRef<HTMLDivElement | null>(null);
  const reasonInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    publicCropAPI.contributorTrust(userId)
      .then((response) => {
        if (cancelled) return;
        setDetail(response.data);
        setLevel(response.data.trust_level);
        setLevelError(false);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [userId, reloadToken]);

  useEffect(() => {
    if (!invalidFocusRequest) return;
    if (invalidFocusRequest.target === 'level') {
      const radio = levelControlRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')
        ?? levelControlRef.current?.querySelector<HTMLInputElement>('input[type="radio"]')
        ?? null;
      focusFirstInvalidField([{ focusTarget: radio, scrollTarget: levelControlRef.current }]);
      return;
    }
    focusFirstInvalidField([{ focusTarget: reasonInputRef.current, scrollTarget: reasonFieldRef.current }]);
  }, [invalidFocusRequest]);

  const reload = (): void => {
    setFailed(false);
    setReloadToken((value) => value + 1);
  };

  const keepsLevel = detail !== null && level === detail.trust_level;
  // The newest history entry is the current decision; retention never removes it.
  const replacesReason = keepsLevel && detail.transitions.length > 0;

  const save = async (): Promise<void> => {
    if (!detail || !detail.can_change || busy || savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    try {
      const response = await publicCropAPI.setContributorTrust(userId, {
        level,
        reason: reason.trim(),
        expected_level: detail.trust_level,
        expected_decision_id: detail.current_decision_id,
      });
      const savedName = formatModeratedContributorLabel(t, response.data.display_name, response.data.user_id);
      showGlobalSnackbar({
        message: replacesReason
          ? t(`${prefix}.reasonReplaced`, { name: savedName })
          : t(`${prefix}.saved`, {
            name: savedName,
            level: t(`${prefix}.levels.${response.data.trust_level}`),
          }),
        severity: 'success',
      });
      onChanged?.();
      onClose();
    } catch (error) {
      const code = extractApiErrorCode(error);
      setErrorKey(code && KNOWN_ERRORS.has(code) ? `${prefix}.errors.${code}` : `${prefix}.errors.generic`);
      if (code === 'trust_level_changed' || code === 'trust_decision_changed') reload();
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!detail || !detail.can_change || busy || savingRef.current) return;
    const missingLevel = keepsLevel && !replacesReason;
    const missingReason = reason.trim() === '';
    if (missingLevel || missingReason) {
      setLevelError(missingLevel);
      setReasonError(missingReason);
      setInvalidFocusRequest((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        target: missingLevel ? 'level' : 'reason',
      }));
      return;
    }
    void save();
  };

  const name = detail
    ? formatModeratedContributorLabel(t, detail.display_name, detail.user_id)
    : t('library.anonymousAuthor');

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={fullScreen}>
      <Box
        component="form"
        noValidate
        onSubmit={handleSubmit}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{t(`${prefix}.dialogTitle`, { name })}</DialogTitle>
        <DialogContent>
          {failed ? (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={reload}>{t('common:runtime.retryAction')}</Button>}
            >
              {t(`${prefix}.loadError`)}
            </Alert>
          ) : !detail ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} aria-label={t('common:messages.loading')} />
            </Box>
          ) : (
            <Stack spacing={2} sx={{ mt: 1 }} data-testid="contributor-trust-dialog">
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Typography variant="body2">{t(`${prefix}.current`)}</Typography>
                <ContributorTrustChip level={detail.trust_level} showDefault />
                {detail.is_moderator ? (
                  <Typography variant="body2" color="text.secondary">{t(`${prefix}.isModerator`)}</Typography>
                ) : null}
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {COUNTED_STATUSES
                  .filter((status) => (detail.contribution_counts[status] ?? 0) > 0)
                  .map((status) => t('library.contributions.statusChipWithCount', {
                    status: t(`library.contributions.status.${status}`),
                    number: detail.contribution_counts[status],
                  }))
                  .join(' · ') || t(`${prefix}.noContributions`)}
              </Typography>
              {errorKey ? <Alert severity="error">{t(errorKey)}</Alert> : null}
              {detail.can_change ? (
                <>
                  <FormControl ref={levelControlRef} error={levelError}>
                    <FormLabel id={levelLabelId}>{t(`${prefix}.levelLabel`)}</FormLabel>
                    <RadioGroup
                      aria-labelledby={levelLabelId}
                      aria-describedby={levelError ? levelErrorId : undefined}
                      aria-invalid={levelError || undefined}
                      value={level}
                      onChange={(event) => {
                        const nextLevel = event.target.value as ContributorTrustLevel;
                        setLevel(nextLevel);
                        if (levelError && (nextLevel !== detail.trust_level || detail.transitions.length > 0)) {
                          setLevelError(false);
                        }
                      }}
                    >
                      {TRUST_LEVELS.map((option) => (
                        <FormControlLabel
                          key={option}
                          value={option}
                          disabled={busy}
                          control={<Radio size="small" />}
                          label={(
                            <Box sx={{ py: 0.5 }}>
                              <Typography variant="body2">{t(`${prefix}.levels.${option}`)}</Typography>
                              <Typography variant="caption" color="text.secondary">
                                {t(`${prefix}.levelHelp.${option}`)}
                              </Typography>
                            </Box>
                          )}
                        />
                      ))}
                    </RadioGroup>
                    {levelError ? (
                      <FormHelperText id={levelErrorId} error sx={{ mx: 0 }}>
                        {t(`${prefix}.chooseOtherLevel`)}
                      </FormHelperText>
                    ) : null}
                  </FormControl>
                  <TrustReasonField
                    value={reason}
                    onChange={(nextValue) => {
                      setReason(nextValue);
                      if (reasonError && nextValue.trim() !== '') {
                        setReasonError(false);
                      }
                    }}
                    error={reasonError}
                    disabled={busy}
                    inputRef={reasonInputRef}
                    containerRef={reasonFieldRef}
                  />
                </>
              ) : (
                <Alert severity="info">{t(`${prefix}.cannotChange`)}</Alert>
              )}
              <Stack spacing={0.5}>
                <Typography component="h3" variant="subtitle2">{t(`${prefix}.history`)}</Typography>
                <Typography variant="caption" color="text.secondary">{t(`${prefix}.historyRetention`)}</Typography>
                {detail.transitions.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">{t(`${prefix}.noHistory`)}</Typography>
                ) : (
                  <Stack component="ul" spacing={0.75} sx={{ listStyle: 'none', p: 0, m: 0 }}>
                    {detail.transitions.map((transition) => (
                      <Box component="li" key={`${transition.created_at}-${transition.to_level}`}>
                        <Typography variant="body2">
                          {transition.from_level === transition.to_level
                            ? t(`${prefix}.reasonReplacedEntry`, {
                              date: formatDate(transition.created_at),
                              level: t(`${prefix}.levels.${transition.to_level}`),
                              name: transition.actor?.display_name || t('library.anonymousAuthor'),
                            })
                            : t(`${prefix}.transition`, {
                              date: formatDate(transition.created_at),
                              from: t(`${prefix}.levels.${transition.from_level}`),
                              to: t(`${prefix}.levels.${transition.to_level}`),
                              name: transition.actor?.display_name || t('library.anonymousAuthor'),
                            })}
                        </Typography>
                        {transition.reason ? (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                          >
                            {transition.reason}
                          </Typography>
                        ) : null}
                      </Box>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button type="button" onClick={onClose} disabled={busy}>{t('library.moderation.cancel')}</Button>
          {detail?.can_change ? (
            <Button type="submit" variant="contained" disabled={busy}>
              {busy
                ? t('library.moderation.saving')
                : t(replacesReason ? `${prefix}.replaceReason` : `${prefix}.save`)}
            </Button>
          ) : null}
        </DialogActions>
      </Box>
    </Dialog>
  );
}
