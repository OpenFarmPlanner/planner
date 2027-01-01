import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import UndoOutlinedIcon from '@mui/icons-material/UndoOutlined';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  CultivationType,
  LiveContribution,
  LiveContributionRevertGroup,
  LiveContributionRevertPreview,
} from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { formatHistoryChangeValue, getCropFieldLabel } from '../../pages/cropsHistoryUtils';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { useMeasurements } from '../../hooks/useMeasurements';

const GROUP_STATUS_COLOR: Record<LiveContributionRevertGroup['status'], 'warning' | 'default' | 'info'> = {
  revertible: 'info',
  conflict: 'warning',
  already_reverted: 'default',
};

const REVERT_ERROR_PREFIX = 'live_contribution_revert_';

export interface LiveContributionRevertDialogProps {
  contribution: LiveContribution;
  onClose: () => void;
  onReverted: () => void;
}

/**
 * Previews and applies the conflict-aware revert of a live contribution
 * (#2419): only groups that still show the contributed values are restored; a
 * group a later edit changed stays as it is.
 */
export default function LiveContributionRevertDialog({
  contribution,
  onClose,
  onReverted,
}: LiveContributionRevertDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const prefix = 'library.moderation.live.revertDialog';
  const [preview, setPreview] = useState<LiveContributionRevertPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    publicCropAPI.liveContributionRevertPreview(contribution.id)
      .then((response) => {
        if (cancelled) return;
        setPreview(response.data);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [contribution.id, reloadToken]);

  const reloadPreview = (): void => {
    setFailed(false);
    setPreview(null);
    setReloadToken((value) => value + 1);
  };

  const revert = async (): Promise<void> => {
    if (!preview || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await publicCropAPI.revertLiveContribution(contribution.id, preview.current_version);
      showGlobalSnackbar({ message: t(`${prefix}.success`), severity: 'success' });
      onReverted();
    } catch (error) {
      const code = extractApiErrorCode(error);
      // A newer version or blocker: show the current preview instead of acting on an old one.
      setNotice(code?.startsWith(REVERT_ERROR_PREFIX) ? t(`${prefix}.changed`) : t(`${prefix}.error`));
      reloadPreview();
    } finally {
      setBusy(false);
    }
  };

  const loading = preview === null && !failed;
  const removesEntry = preview?.kind === 'new_publish';
  const revertDisabledReason = busy
    ? t('common:disabledReasons.busy')
    : loading
      ? t('common:messages.loading')
      : !preview || preview.blocker !== null
        ? t(`${prefix}.notRevertible`)
        : '';

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={fullScreen}>
      <DialogTitle sx={{ overflowWrap: 'anywhere' }}>
        {t(`${prefix}.title`, { name: contribution.public_crop.label })}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {notice ? <Alert severity="warning">{notice}</Alert> : null}
          {failed ? (
            <Alert
              severity="error"
              action={<Button color="inherit" size="small" onClick={reloadPreview}>{t('common:runtime.retryAction')}</Button>}
            >
              {t(`${prefix}.loadError`)}
            </Alert>
          ) : null}
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} aria-label={t('common:messages.loading')} />
            </Box>
          ) : null}
          {preview ? (
            <>
              <Typography variant="body2">
                {t(removesEntry ? `${prefix}.introNewEntry` : `${prefix}.introEdit`)}
              </Typography>
              {preview.blocker ? (
                <Alert severity="info" data-testid="live-contribution-revert-blocker">
                  {t(`${prefix}.blockers.${preview.blocker}`, { count: preview.later_versions })}
                </Alert>
              ) : null}
              {preview.groups.map((group) => (
                <RevertGroupCard
                  key={group.group} group={group} growthDurationTypes={contribution.growth_duration_types}
                />
              ))}
            </>
          ) : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        <Button onClick={onClose} disabled={busy}>{t('library.moderation.cancel')}</Button>
        <DisabledActionTooltip title={revertDisabledReason}>
          <Button
            variant="contained"
            color="warning"
            startIcon={<UndoOutlinedIcon />}
            disabled={revertDisabledReason !== ''}
            onClick={() => void revert()}
          >
            {busy ? t('library.moderation.saving') : t(removesEntry ? `${prefix}.confirmRemove` : `${prefix}.confirm`)}
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
    </Dialog>
  );
}

function RevertGroupCard({ group, growthDurationTypes }: {
  group: LiveContributionRevertGroup; growthDurationTypes?: readonly CultivationType[];
}) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  const prefix = 'library.moderation.live.revertDialog';
  return (
    <Box
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}
      data-testid={`live-contribution-revert-group-${group.group}`}
    >
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
        <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
          {group.fields.map((field) => getCropFieldLabel(field, t, measurements, growthDurationTypes)).join(' / ')}
        </Typography>
        <Chip size="small" color={GROUP_STATUS_COLOR[group.status]} label={t(`${prefix}.groupStatus.${group.status}`)} />
      </Stack>
      <Stack spacing={0.5}>
        {group.fields.map((field) => (
          <Typography key={field} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {t(`${prefix}.values`, {
              field: group.fields.length > 1 ? getCropFieldLabel(field, t, measurements) : '',
              previous: formatHistoryChangeValue(group.previous[field], field, t, measurements, { ...group.current, ...group.previous }),
              current: formatHistoryChangeValue(group.current[field], field, t, measurements, group.current),
              context: group.fields.length > 1 ? 'field' : undefined,
            })}
          </Typography>
        ))}
      </Stack>
    </Box>
  );
}
