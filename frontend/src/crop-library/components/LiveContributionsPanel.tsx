import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  FormControlLabel,
  Link,
  MenuItem,
  Pagination,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import DoneAllOutlinedIcon from '@mui/icons-material/DoneAllOutlined';
import ManageAccountsOutlinedIcon from '@mui/icons-material/ManageAccountsOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import UndoOutlinedIcon from '@mui/icons-material/UndoOutlined';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import { publicCropAPI } from '../../api/api';
import type { LiveContribution, LiveContributionFilters } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { getCropFieldLabel } from '../../pages/cropsHistoryUtils';
import { ContributorTrustChip } from './ContributorTrustChip';
import LiveContributionRevertDialog from './LiveContributionRevertDialog';
import { summarizeProposedProvenance } from '../contributorSources';
import { useDecisionFocus } from '../useDecisionFocus';
import { isSafeHttpUrl } from '../provenanceGroups';
import { LIVE_ROUTING_REASONS, extractRoutingReasons } from '../routingReasons';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';
import { useMeasurements } from '../../hooks/useMeasurements';

const PAGE_SIZE = 20;
const ALL = '__all__';
const STATUS_OPTIONS = ['live', 'reverted', 'all'] as const;
const SEEN_OPTIONS = ['unseen', 'seen', 'all'] as const;
const KIND_OPTIONS = ['edit', 'new_publish'] as const;

interface FeedFilters {
  status: NonNullable<LiveContributionFilters['status']>;
  seen: NonNullable<LiveContributionFilters['seen']>;
  kind: LiveContributionFilters['kind'] | '';
  search: string;
  contributor: string;
  since: string;
  until: string;
  reported: boolean;
}

const INITIAL_FILTERS: FeedFilters = {
  status: 'live', seen: 'unseen', kind: '', search: '', contributor: '', since: '', until: '', reported: false,
};

function feedParams(filters: FeedFilters, page: number): LiveContributionFilters {
  return {
    status: filters.status,
    seen: filters.seen,
    page,
    page_size: PAGE_SIZE,
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.search.trim() ? { search: filters.search.trim() } : {}),
    ...(filters.contributor.trim() ? { contributor: filters.contributor.trim() } : {}),
    ...(filters.since ? { since: filters.since } : {}),
    ...(filters.until ? { until: filters.until } : {}),
    ...(filters.reported ? { reported: true } : {}),
  };
}

export interface LiveContributionsPanelProps {
  formatDate: (value?: string | null) => string;
  onManageContributor: (userId: number) => void;
  /** Called after a revert or "seen" changed what the counts report. */
  onChanged?: () => void;
  /** Bumped by the page after a decision elsewhere; the list refreshes in place. */
  refreshToken?: number;
  /** Called once the first load has settled, successfully or not. */
  onFirstLoad?: () => void;
}

/**
 * The recent-live feed (#2419): contributions published without a moderator's
 * decision. "Seen" only records that a moderator looked at one; it is not a
 * review. Reverting goes through the conflict-aware revert dialog.
 */
function LiveContributionsPanel({
  formatDate,
  onManageContributor,
  onChanged,
  refreshToken = 0,
  onFirstLoad,
}: LiveContributionsPanelProps) {
  const { t } = useTranslation(['crops', 'common']);
  const titleId = useId();
  const prefix = 'library.moderation.live';
  const [filters, setFilters] = useState<FeedFilters>(INITIAL_FILTERS);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<LiveContribution[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reverting, setReverting] = useState<LiveContribution | null>(null);
  const sequence = useRef(0);
  const loadRef = useRef<(signal?: AbortSignal, background?: boolean) => Promise<void>>(async () => undefined);
  const captureDecisionFocus = useDecisionFocus();
  const restoreRevertFocusRef = useRef<() => void>(() => undefined);

  const onFirstLoadRef = useRef(onFirstLoad);
  useEffect(() => {
    onFirstLoadRef.current = onFirstLoad;
  }, [onFirstLoad]);

  // A background load keeps the shown rows; only a new query shows the spinner.
  const load = useCallback(async (signal?: AbortSignal, background = false): Promise<void> => {
    const current = ++sequence.current;
    if (!background) setLoading(true);
    setFailed(false);
    try {
      const response = await publicCropAPI.liveContributions(feedParams(filters, page));
      if (current !== sequence.current || signal?.aborted) return;
      // Decisions can empty the last page: step back instead of showing an empty one.
      if (background && page > 1 && response.data.results.length === 0) {
        setPage(page - 1);
        return;
      }
      setRows(response.data.results);
      setTotal(response.data.count);
    } catch (error) {
      if (current !== sequence.current || signal?.aborted) return;
      // The server answers 404 for a page the decisions have emptied.
      if (background && page > 1 && (error as { response?: { status?: number } }).response?.status === 404) {
        setPage(page - 1);
        return;
      }
      if (!background) {
        setFailed(true);
        return;
      }
      showGlobalSnackbar({
        message: t(`${prefix}.loadError`),
        severity: 'error',
        actionLabel: t('common:runtime.retryAction'),
        onAction: () => { void loadRef.current(undefined, true); },
      });
    } finally {
      if (current === sequence.current && !signal?.aborted) {
        setLoading(false);
        onFirstLoadRef.current?.();
      }
    }
  }, [filters, page, t]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const seenRefreshTokenRef = useRef(refreshToken);
  useEffect(() => {
    if (seenRefreshTokenRef.current === refreshToken) return;
    seenRefreshTokenRef.current = refreshToken;
    void loadRef.current(undefined, true);
  }, [refreshToken]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => { void load(controller.signal); }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [load]);

  const updateFilters = (patch: Partial<FeedFilters>): void => {
    setFilters((previous) => ({ ...previous, ...patch }));
    setPage(1);
  };

  /** Shows a decision at once, dropping rows the filters no longer include. */
  const applyDecision = (ids: number[], patch: Partial<LiveContribution>, leaves: boolean): void => {
    const remaining = leaves
      ? rows.filter((row) => !ids.includes(row.id))
      : rows.map((row) => (ids.includes(row.id) ? { ...row, ...patch } : row));
    setRows(remaining);
    setTotal((previous) => previous - (rows.length - remaining.length));
    if (remaining.length === 0 && page > 1) {
      setLoading(true);
      setPage(page - 1);
    } else if (!onChanged) {
      void loadRef.current(undefined, true);
    }
    // The page answers with a new refresh token, which reloads the feed.
    onChanged?.();
  };

  const markSeen = async (ids: number[]): Promise<void> => {
    if (busy || ids.length === 0) return;
    const restoreFocus = captureDecisionFocus('live', `live:${ids[0]}`);
    setBusy(true);
    try {
      await publicCropAPI.markLiveContributionsSeen(ids);
      showGlobalSnackbar({ message: t(`${prefix}.markSeenSuccess`, { count: ids.length }), severity: 'success' });
      applyDecision(ids, { moderator_seen_at: new Date().toISOString() }, filters.seen === 'unseen');
    } catch {
      showGlobalSnackbar({ message: t(`${prefix}.markSeenError`), severity: 'error' });
    } finally {
      setBusy(false);
      restoreFocus();
    }
  };

  const unseenShown = rows.filter((row) => row.moderator_seen_at === null).map((row) => row.id);
  const busyReason = busy ? t('common:disabledReasons.busy') : '';

  return (
    <Paper
      component="section"
      aria-labelledby={titleId}
      variant="outlined"
      sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}
      data-testid="live-contributions-panel"
      data-trust-section
      data-decision-list="live"
      tabIndex={-1}
    >
      <Typography component="h2" id={titleId} variant="h6" sx={{ mb: 0.5 }} tabIndex={-1} data-decision-heading>
        {t(`${prefix}.title`)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t(`${prefix}.intro`)}
      </Typography>
      <Box
        sx={{
          display: 'grid',
          gap: 1,
          mb: 1.5,
          gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 220px))' },
        }}
      >
        <TextField
          select
          size="small"
          label={t(`${prefix}.filters.status`)}
          value={filters.status}
          onChange={(event) => updateFilters({ status: event.target.value as FeedFilters['status'] })}
        >
          {STATUS_OPTIONS.map((option) => (
            <MenuItem key={option} value={option}>{t(`${prefix}.filters.statusOptions.${option}`)}</MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label={t(`${prefix}.filters.seen`)}
          value={filters.seen}
          onChange={(event) => updateFilters({ seen: event.target.value as FeedFilters['seen'] })}
        >
          {SEEN_OPTIONS.map((option) => (
            <MenuItem key={option} value={option}>{t(`${prefix}.filters.seenOptions.${option}`)}</MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label={t('library.moderation.contributions.columns.kind')}
          value={filters.kind || ALL}
          onChange={(event) => updateFilters({
            kind: event.target.value === ALL ? '' : event.target.value as FeedFilters['kind'],
          })}
        >
          <MenuItem value={ALL}>{t('library.moderation.contributions.filters.all')}</MenuItem>
          {KIND_OPTIONS.map((kind) => (
            <MenuItem key={kind} value={kind}>{t(`library.moderation.contributions.kind.${kind}`)}</MenuItem>
          ))}
        </TextField>
        <TextField
          size="small"
          label={t(`${prefix}.filters.search`)}
          value={filters.search}
          onChange={(event) => updateFilters({ search: event.target.value })}
        />
        <TextField
          size="small"
          label={t('library.moderation.contributions.filters.contributor')}
          placeholder={t(`${prefix}.filters.contributorPlaceholder`)}
          value={filters.contributor}
          onChange={(event) => updateFilters({ contributor: event.target.value })}
        />
        <TextField
          size="small"
          type="date"
          label={t(`${prefix}.filters.since`)}
          value={filters.since}
          onChange={(event) => updateFilters({ since: event.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        <TextField
          size="small"
          type="date"
          label={t(`${prefix}.filters.until`)}
          value={filters.until}
          onChange={(event) => updateFilters({ until: event.target.value })}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        <FormControlLabel
          sx={{ ml: 0 }}
          control={(
            <Checkbox
              size="small"
              checked={filters.reported}
              onChange={(event) => updateFilters({ reported: event.target.checked })}
            />
          )}
          label={t(`${prefix}.filters.reported`)}
        />
      </Box>
      {unseenShown.length > 0 ? (
        <DisabledActionTooltip title={busyReason}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<DoneAllOutlinedIcon />}
            disabled={busy}
            onClick={() => void markSeen(unseenShown)}
            sx={{ mb: 1.5, width: { xs: '100%', sm: 'auto' } }}
          >
            {t(`${prefix}.markShownSeen`, { count: unseenShown.length })}
          </Button>
        </DisabledActionTooltip>
      ) : null}
      {failed ? (
        <Alert
          severity="error"
          action={<Button color="inherit" size="small" onClick={() => void load()}>{t('common:runtime.retryAction')}</Button>}
        >
          {t(`${prefix}.loadError`)}
        </Alert>
      ) : loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} aria-label={t('common:messages.loading')} />
        </Box>
      ) : rows.length === 0 ? (
        <Typography color="text.secondary">{t(`${prefix}.empty`)}</Typography>
      ) : (
        <Stack spacing={1} component="ul" sx={{ listStyle: 'none', p: 0, m: 0, maxHeight: 480, overflowY: 'auto' }}>
          {rows.map((row) => (
            <LiveContributionRow
              key={row.id}
              row={row}
              busy={busy}
              formatDate={formatDate}
              onMarkSeen={() => void markSeen([row.id])}
              onRevert={() => {
                restoreRevertFocusRef.current = captureDecisionFocus('live', `live:${row.id}`);
                setReverting(row);
              }}
              onManageContributor={onManageContributor}
            />
          ))}
        </Stack>
      )}
      {total > PAGE_SIZE ? (
        <Pagination
          sx={{ mt: 1.5 }}
          count={Math.ceil(total / PAGE_SIZE)}
          page={page}
          size="small"
          disabled={loading || busy}
          onChange={(_, value) => setPage(value)}
        />
      ) : null}
      {reverting ? (
        <LiveContributionRevertDialog
          contribution={reverting}
          onClose={() => setReverting(null)}
          onReverted={() => {
            setReverting(null);
            applyDecision([reverting.id], { status: 'reverted' }, filters.status === 'live');
            restoreRevertFocusRef.current();
          }}
        />
      ) : null}
    </Paper>
  );
}

interface LiveContributionRowProps {
  row: LiveContribution;
  busy: boolean;
  formatDate: (value?: string | null) => string;
  onMarkSeen: () => void;
  onRevert: () => void;
  onManageContributor: (userId: number) => void;
}

function LiveContributionRow({
  row,
  busy,
  formatDate,
  onMarkSeen,
  onRevert,
  onManageContributor,
}: LiveContributionRowProps) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const prefix = 'library.moderation.live';
  const busyReason = busy ? t('common:disabledReasons.busy') : '';
  const contributorName = formatModeratedContributorLabel(t, row.contributor.display_name, row.contributor.id);
  const fields = row.changed_fields.map((field) => getCropFieldLabel(field, t, measurements, row.growth_duration_types)).join(', ');
  const sources = summarizeProposedProvenance(row.proposed_provenance);
  const contributorId = row.contributor.id;
  return (
    <Box
      component="li"
      data-testid={`live-contribution-row-${row.id}`}
      data-decision-row={`live:${row.id}`}
      aria-label={row.public_crop.label}
      tabIndex={-1}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}
    >
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={1}
        sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', md: 'flex-start' } }}
      >
        <Stack spacing={0.5} sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
            {row.public_crop.label}
          </Typography>
          <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <Chip size="small" variant="outlined" label={t(`library.moderation.contributions.kind.${row.proposal_kind}`)} />
            {row.status === 'reverted' ? (
              <Chip size="small" label={t('library.contributions.status.reverted')} />
            ) : null}
            {row.moderator_seen_at === null ? (
              <Chip size="small" color="info" variant="outlined" label={t(`${prefix}.unseen`)} />
            ) : null}
            <ContributorTrustChip level={row.contributor.trust_level} />
            {extractRoutingReasons(row.routing, LIVE_ROUTING_REASONS, 'live').map((reason) => (
              <Chip
                key={reason}
                size="small"
                variant="outlined"
                data-testid={`live-contribution-reason-${reason}-${row.id}`}
                label={t(`library.contributions.liveReason.${reason}`)}
              />
            ))}
            {row.paired_contribution ? (
              <Chip
                size="small"
                variant="outlined"
                label={t(`${prefix}.paired`, { id: row.paired_contribution.id })}
              />
            ) : null}
            {row.open_report_count > 0 ? (
              <Chip
                size="small"
                color="warning"
                variant="outlined"
                label={t(`${prefix}.reports`, { count: row.open_report_count })}
              />
            ) : null}
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {t(`${prefix}.byline`, { name: contributorName, date: formatDate(row.created_at) })}
          </Typography>
          {fields ? (
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {t(`${prefix}.fields`, { fields })}
            </Typography>
          ) : null}
          {sources.length > 0 ? (
            <Stack
              direction="row"
              spacing={0.5}
              data-testid={`live-contribution-sources-${row.id}`}
              sx={{ alignItems: 'flex-start', color: 'text.secondary', minWidth: 0 }}
            >
              <MenuBookOutlinedIcon sx={{ fontSize: 15, mt: 0.25, flexShrink: 0 }} aria-hidden="true" />
              <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
                {t('library.provenance.contributor.liveSourcesLabel')}
                {': '}
                {sources.map((src, index) => {
                  const kindLabel = src.kind ? t(`library.provenance.sourceKinds.${src.kind}`) : '';
                  const label = src.title || src.url || kindLabel || src.scope;
                  const hasUrl = isSafeHttpUrl(src.url);
                  const details = [src.note, src.title || src.url || kindLabel ? src.scope : '']
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <Box component="span" key={`${src.title}-${src.url}-${src.scope}-${index}`}>
                      {index > 0 ? ' · ' : null}
                      {hasUrl ? (
                        <Link
                          href={src.url}
                          target="_blank"
                          rel="nofollow ugc noopener"
                          underline="hover"
                          color="inherit"
                        >
                          {label}
                        </Link>
                      ) : (
                        label
                      )}
                      {details ? ` (${details})` : null}
                    </Box>
                  );
                })}
              </Typography>
            </Stack>
          ) : null}
          {row.status === 'reverted' && row.revert_result?.conflict_groups?.length ? (
            <Typography variant="caption" color="text.secondary">
              {t(`${prefix}.revertedWithConflicts`, { count: row.revert_result.conflict_groups.length })}
            </Typography>
          ) : null}
        </Stack>
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{ flexWrap: 'wrap', justifyContent: { xs: 'flex-start', md: 'flex-end' }, flexShrink: 0 }}
        >
          {row.moderator_seen_at === null ? (
            <DisabledActionTooltip title={busyReason}>
              <Button
                size="small"
                startIcon={<VisibilityOutlinedIcon />}
                disabled={busy}
                onClick={onMarkSeen}
              >
                {t(`${prefix}.markSeen`)}
              </Button>
            </DisabledActionTooltip>
          ) : null}
          {contributorId !== null ? (
            <Button
              size="small"
              startIcon={<ManageAccountsOutlinedIcon />}
              data-trust-manage-user={contributorId}
              onClick={() => onManageContributor(contributorId)}
            >
              {t('library.moderation.trust.manage')}
            </Button>
          ) : null}
          {row.status === 'live' ? (
            <DisabledActionTooltip title={busyReason}>
              <Button
                size="small"
                variant="outlined"
                color="warning"
                startIcon={<UndoOutlinedIcon />}
                disabled={busy}
                onClick={onRevert}
              >
                {t(`${prefix}.revert`)}
              </Button>
            </DisabledActionTooltip>
          ) : null}
        </Stack>
      </Stack>
    </Box>
  );
}

export default memo(LiveContributionsPanel);
