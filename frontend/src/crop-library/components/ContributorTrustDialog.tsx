import { useEffect, useId, useState } from 'react';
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
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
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
  const prefix = 'library.moderation.trust';
  const [detail, setDetail] = useState<ContributorTrustDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [level, setLevel] = useState<ContributorTrustLevel>('new');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    publicCropAPI.contributorTrust(userId)
      .then((response) => {
        if (cancelled) return;
        setDetail(response.data);
        setLevel(response.data.trust_level);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [userId, reloadToken]);

  const reload = (): void => {
    setFailed(false);
    setReloadToken((value) => value + 1);
  };

  const keepsLevel = detail !== null && level === detail.trust_level;
  // The newest history entry is the current decision; retention never removes it.
  const replacesReason = keepsLevel && detail.transitions.length > 0;

  const save = async (): Promise<void> => {
    if (!detail || busy) return;
    setBusy(true);
    setErrorKey(null);
    try {
      const response = await publicCropAPI.setContributorTrust(userId, {
        level,
        reason: reason.trim(),
        expected_level: detail.trust_level,
        expected_decision_id: detail.current_decision_id,
      });
      setDetail(response.data);
      setReason('');
      const savedName = response.data.display_name || t('library.anonymousAuthor');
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
    } catch (error) {
      const code = extractApiErrorCode(error);
      setErrorKey(code && KNOWN_ERRORS.has(code) ? `${prefix}.errors.${code}` : `${prefix}.errors.generic`);
      if (code === 'trust_level_changed' || code === 'trust_decision_changed') reload();
    } finally {
      setBusy(false);
    }
  };

  const trimmedReason = reason.trim();
  const saveDisabledReason = busy
    ? t('common:disabledReasons.busy')
    : !detail?.can_change
      ? t(`${prefix}.cannotChange`)
      : keepsLevel && !replacesReason
        ? t(`${prefix}.chooseOtherLevel`)
        : trimmedReason === ''
          ? t(`${prefix}.reasonRequired`)
          : '';
  const name = detail?.display_name || t('library.anonymousAuthor');

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={fullScreen}>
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
                <FormControl>
                  <FormLabel id={levelLabelId}>{t(`${prefix}.levelLabel`)}</FormLabel>
                  <RadioGroup
                    aria-labelledby={levelLabelId}
                    value={level}
                    onChange={(event) => setLevel(event.target.value as ContributorTrustLevel)}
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
                </FormControl>
                <TextField
                  label={t(`${prefix}.reason`)}
                  helperText={t(`${prefix}.reasonHint`)}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={busy}
                  size="small"
                  multiline
                  minRows={2}
                  required
                  fullWidth
                  slotProps={{ htmlInput: { maxLength: TRUST_REASON_MAX_LENGTH } }}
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
        <Button onClick={onClose} disabled={busy}>{t('library.moderation.cancel')}</Button>
        {detail?.can_change ? (
          <DisabledActionTooltip title={saveDisabledReason}>
            <Button variant="contained" disabled={saveDisabledReason !== ''} onClick={() => void save()}>
              {busy
                ? t('library.moderation.saving')
                : t(replacesReason ? `${prefix}.replaceReason` : `${prefix}.save`)}
            </Button>
          </DisabledActionTooltip>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}
