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
  FormControlLabel,
  MenuItem,
  Pagination,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import ManageAccountsOutlinedIcon from '@mui/icons-material/ManageAccountsOutlined';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  ContributorTrustLevel,
  ContributorTrustSummary,
  CropLibraryContributionStats,
  DirectPublicationSwitch,
} from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { ContributorTrustChip } from './ContributorTrustChip';
import { TRUST_REASON_MAX_LENGTH } from './ContributorTrustDialog';

const STAT_KEYS = [
  'queued', 'live', 'partial_submissions', 'accepted', 'partially_accepted', 'rejected', 'reverted', 'conflict',
] as const;
const LISTED_LEVELS: readonly ContributorTrustLevel[] = ['established', 'review_required', 'contributions_disabled'];
const ALL = '__all__';
const TRUST_PAGE_SIZE = 20;

export interface ContributionPolicyPanelProps {
  formatDate: (value?: string | null) => string;
  onManageContributor: (userId: number) => void;
  /** Bumped by the page after a decision elsewhere changed the counts or trust levels. */
  refreshToken: number;
}

/**
 * Counts, the emergency switch for ordinary direct publication and the
 * accounts whose contributions are routed differently from the default (#2419).
 */
export default function ContributionPolicyPanel({
  formatDate,
  onManageContributor,
  refreshToken,
}: ContributionPolicyPanelProps) {
  const { t } = useTranslation(['crops', 'common']);
  const titleId = useId();
  const prefix = 'library.moderation.policy';
  const [stats, setStats] = useState<CropLibraryContributionStats | null>(null);
  const [policy, setPolicy] = useState<DirectPublicationSwitch | null>(null);
  const [failed, setFailed] = useState(false);
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false);
  const [switchReason, setSwitchReason] = useState('');
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([publicCropAPI.contributionStats(), publicCropAPI.contributionPolicy()])
      .then(([statsResponse, policyResponse]) => {
        if (cancelled) return;
        setStats(statsResponse.data);
        setPolicy(policyResponse.data);
        setFailed(false);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [refreshToken, reloadToken]);

  const reload = (): void => {
    setFailed(false);
    setReloadToken((value) => value + 1);
  };

  const toggleDirectPublication = async (): Promise<void> => {
    if (!policy || switchBusy) return;
    setSwitchBusy(true);
    setSwitchError(null);
    try {
      const response = await publicCropAPI.setDirectPublication({
        direct_publication_enabled: !policy.direct_publication_enabled,
        reason: switchReason.trim(),
        expected_enabled: policy.direct_publication_enabled,
      });
      setPolicy(response.data);
      setSwitchDialogOpen(false);
      setSwitchReason('');
      showGlobalSnackbar({
        message: t(response.data.direct_publication_enabled ? `${prefix}.resumed` : `${prefix}.paused`),
        severity: 'success',
      });
    } catch (error) {
      const code = extractApiErrorCode(error);
      setSwitchError(code === 'publication_switch_changed' ? `${prefix}.switchChanged` : `${prefix}.switchError`);
      if (code === 'publication_switch_changed') reload();
    } finally {
      setSwitchBusy(false);
    }
  };

  const enabled = policy?.direct_publication_enabled ?? true;
  const lastChange = policy?.history[0];

  return (
    <Paper
      component="section"
      aria-labelledby={titleId}
      variant="outlined"
      sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}
      data-testid="contribution-policy-panel"
      data-trust-section
      tabIndex={-1}
    >
      <Typography component="h2" id={titleId} variant="h6" sx={{ mb: 1.5 }}>
        {t(`${prefix}.title`)}
      </Typography>
      {failed ? (
        <Alert
          severity="error"
          sx={{ mb: 1.5 }}
          action={<Button color="inherit" size="small" onClick={reload}>{t('common:runtime.retryAction')}</Button>}
        >
          {t(`${prefix}.loadError`)}
        </Alert>
      ) : !stats || !policy ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} aria-label={t('common:messages.loading')} />
        </Box>
      ) : (
        <Stack spacing={2}>
          <Box
            component="dl"
            data-testid="contribution-stats"
            sx={{
              display: 'grid',
              gap: 1,
              m: 0,
              gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' },
            }}
          >
            {STAT_KEYS.map((key) => (
              <Box key={key} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1, minWidth: 0 }}>
                <Typography component="dt" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  {t(`${prefix}.stats.${key}`)}
                </Typography>
                <Typography component="dd" variant="h6" sx={{ m: 0 }} data-testid={`contribution-stat-${key}`}>
                  {stats[key]}
                </Typography>
              </Box>
            ))}
          </Box>
          <Stack spacing={0.5}>
            <FormControlLabel
              sx={{ ml: 0, alignItems: 'flex-start' }}
              control={(
                <Switch
                  checked={enabled}
                  onChange={() => {
                    setSwitchReason('');
                    setSwitchError(null);
                    setSwitchDialogOpen(true);
                  }}
                  slotProps={{ input: { 'aria-describedby': `${titleId}-switch-help` } }}
                />
              )}
              label={(
                <Box sx={{ pt: 1 }}>
                  <Typography variant="body2">{t(`${prefix}.switchLabel`)}</Typography>
                  <Typography id={`${titleId}-switch-help`} variant="caption" color="text.secondary">
                    {t(enabled ? `${prefix}.switchOnHelp` : `${prefix}.switchOffHelp`)}
                  </Typography>
                </Box>
              )}
            />
            {lastChange ? (
              <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {t(lastChange.direct_publication_enabled ? `${prefix}.lastResumed` : `${prefix}.lastPaused`, {
                  date: formatDate(lastChange.created_at),
                  name: lastChange.actor?.display_name || t('library.anonymousAuthor'),
                  reason: lastChange.reason,
                })}
              </Typography>
            ) : null}
          </Stack>
          {!enabled ? (
            <Alert severity="warning" data-testid="direct-publication-paused">{t(`${prefix}.pausedNotice`)}</Alert>
          ) : null}
        </Stack>
      )}
      <ContributorTrustList
        formatDate={formatDate}
        onManageContributor={onManageContributor}
        refreshToken={refreshToken}
      />
      <Dialog open={switchDialogOpen} onClose={switchBusy ? undefined : () => setSwitchDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t(enabled ? `${prefix}.pauseTitle` : `${prefix}.resumeTitle`)}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <Typography variant="body2">{t(enabled ? `${prefix}.pauseMessage` : `${prefix}.resumeMessage`)}</Typography>
            {switchError ? <Alert severity="error">{t(switchError)}</Alert> : null}
            <TextField
              label={t('library.moderation.trust.reason')}
              value={switchReason}
              onChange={(event) => setSwitchReason(event.target.value)}
              disabled={switchBusy}
              size="small"
              multiline
              minRows={2}
              required
              fullWidth
              slotProps={{ htmlInput: { maxLength: TRUST_REASON_MAX_LENGTH } }}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={() => setSwitchDialogOpen(false)} disabled={switchBusy}>
            {t('library.moderation.cancel')}
          </Button>
          <DisabledActionTooltip
            title={switchBusy
              ? t('common:disabledReasons.busy')
              : switchReason.trim() === '' ? t('library.moderation.trust.reasonRequired') : ''}
          >
            <Button
              variant="contained"
              color={enabled ? 'warning' : 'primary'}
              disabled={switchBusy || switchReason.trim() === ''}
              onClick={() => void toggleDirectPublication()}
            >
              {switchBusy
                ? t('library.moderation.saving')
                : t(enabled ? `${prefix}.pauseConfirm` : `${prefix}.resumeConfirm`)}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}

function ContributorTrustList({
  formatDate,
  onManageContributor,
  refreshToken,
}: ContributionPolicyPanelProps) {
  const { t } = useTranslation(['crops', 'common']);
  const headingId = useId();
  const prefix = 'library.moderation.trust';
  const [level, setLevel] = useState<ContributorTrustLevel | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ContributorTrustSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      setLoading(true);
      setFailed(false);
      publicCropAPI.contributorTrustList({
        page,
        page_size: TRUST_PAGE_SIZE,
        ...(level ? { level } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      })
        .then((response) => {
          if (cancelled) return;
          setRows(response.data.results);
          setTotal(response.data.count);
        })
        .catch(() => { if (!cancelled) setFailed(true); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [level, search, page, refreshToken]);

  return (
    <Stack spacing={1.5} sx={{ mt: 2 }} component="section" aria-labelledby={headingId}>
      <Typography component="h3" id={headingId} variant="subtitle1">{t(`${prefix}.listTitle`)}</Typography>
      <Typography variant="body2" color="text.secondary">{t(`${prefix}.listIntro`)}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <TextField
          select
          size="small"
          label={t(`${prefix}.levelLabel`)}
          value={level || ALL}
          onChange={(event) => {
            setLevel(event.target.value === ALL ? '' : event.target.value as ContributorTrustLevel);
            setPage(1);
          }}
          sx={{ minWidth: { sm: 220 } }}
        >
          <MenuItem value={ALL}>{t('library.moderation.contributions.filters.all')}</MenuItem>
          {LISTED_LEVELS.map((option) => (
            <MenuItem key={option} value={option}>{t(`${prefix}.levels.${option}`)}</MenuItem>
          ))}
        </TextField>
        <TextField
          size="small"
          label={t('library.moderation.contributions.filters.contributor')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
          sx={{ minWidth: { sm: 220 } }}
        />
      </Stack>
      {failed ? (
        <Alert severity="error">{t(`${prefix}.listLoadError`)}</Alert>
      ) : loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 1 }}>
          <CircularProgress size={20} aria-label={t('common:messages.loading')} />
        </Box>
      ) : rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary">{t(`${prefix}.listEmpty`)}</Typography>
      ) : (
        <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0 }}>
          {rows.map((row) => (
            <Box
              component="li"
              key={row.user_id}
              data-testid={`contributor-trust-row-${row.user_id}`}
              sx={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 1,
                alignItems: 'center',
                justifyContent: 'space-between',
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                px: 1.5,
                py: 1,
              }}
            >
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', minWidth: 0 }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {row.display_name || t('library.anonymousAuthor')}
                </Typography>
                <ContributorTrustChip level={row.trust_level} />
                <Typography variant="caption" color="text.secondary">
                  {t(`${prefix}.changedAt`, { date: formatDate(row.updated_at) })}
                </Typography>
              </Stack>
              <Button
                size="small"
                startIcon={<ManageAccountsOutlinedIcon />}
                data-trust-manage-user={row.user_id}
                onClick={() => onManageContributor(row.user_id)}
              >
                {t(`${prefix}.manage`)}
              </Button>
            </Box>
          ))}
        </Stack>
      )}
      {total > TRUST_PAGE_SIZE ? (
        <Pagination
          count={Math.ceil(total / TRUST_PAGE_SIZE)}
          page={page}
          size="small"
          disabled={loading}
          onChange={(_, value) => setPage(value)}
        />
      ) : null}
    </Stack>
  );
}
