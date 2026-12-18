import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputAdornment,
  Pagination,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloseIcon from '@mui/icons-material/Close';
import SearchOutlinedIcon from '@mui/icons-material/SearchOutlined';
import UndoOutlinedIcon from '@mui/icons-material/UndoOutlined';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import { publicCropAPI } from '../../api/api';
import type {
  CropLibraryContribution,
  CropLibraryContributionDetail,
  CropLibraryContributionStatusCounts,
  CropLibraryContributionStatusFilter,
} from '../../api/types';
import { useAuth } from '../../auth/useAuth';
import {
  segmentedToggleButtonGroupSx,
  segmentedToggleButtonSx,
} from '../../components/buttons/segmentedControlStyles';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import LoadRetryButton from '../../components/LoadRetryButton';
import { loadRetryAlertSx } from '../../components/loadRetryStyles';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import { ContributionDetailDialog } from './ContributionDetailDialog';
import { contributionStatusColor } from './contributionStatus';
import { isContributorTrustEnabled } from '../contributorTrust';
import { LIVE_ROUTING_REASONS, extractRoutingReasons } from '../routingReasons';

export type ContributionsScope = 'mine' | 'project';

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 250;

const EMPTY_COUNTS: CropLibraryContributionStatusCounts = {
  all: 0,
  pending: 0,
  approved: 0,
  partially_approved: 0,
  rejected: 0,
  withdrawn: 0,
  closed: 0,
  merged: 0,
  live: 0,
  reverted: 0,
};

const STATUS_FILTER_ORDER: readonly CropLibraryContributionStatusFilter[] = [
  'all',
  'pending',
  'live',
  'approved',
  'partially_approved',
  'rejected',
  'reverted',
  'withdrawn',
  'closed',
  'merged',
];
/** Statuses that exist only while contributor trust is active (#2419). */
const LIVE_STATUS_FILTERS = new Set<CropLibraryContributionStatusFilter>(['live', 'reverted']);

/**
 * Says what a live contribution is (published, but never reviewed) and links a
 * mixed submission's two halves, so a direct publication never reads as a
 * moderator's approval (#2419, #2578).
 */
function ContributionPublicationNote({ item }: { item: CropLibraryContribution }) {
  const { t } = useTranslation('crops');
  const notes: string[] = [];
  if (item.status === 'live') notes.push(t('library.contributions.liveShort'));
  if (item.status === 'reverted') notes.push(t('library.contributions.revertedShort'));
  if (item.status === 'live' || item.status === 'reverted') {
    for (const reason of extractRoutingReasons(item.routing, LIVE_ROUTING_REASONS, 'live')) {
      notes.push(t(`library.contributions.liveReason.${reason}`));
    }
  }
  if (item.paired_contribution) {
    notes.push(t(
      item.paired_contribution.status === 'pending'
        ? 'library.contributions.pairedPendingShort'
        : 'library.contributions.pairedShort',
      { id: item.paired_contribution.id },
    ));
  }
  if (notes.length === 0) return null;
  return (
    <Typography variant="caption" color="text.secondary" data-testid={`contribution-publication-note-${item.id}`}>
      {notes.join(' · ')}
    </Typography>
  );
}

export interface MyContributionsViewProps {
  initialScope?: ContributionsScope;
  initialContributionId?: number | null;
  initialPublicCropId?: number | null;
  onScopeChange?: (scope: ContributionsScope) => void;
  onContributionSelect?: (contributionId: number | null) => void;
  onClearPublicCropFilter?: () => void;
  onPendingCountChange?: (count: number) => void;
  /** Leads back to the crop library; renders a link at the top of the view when set. */
  onBack?: () => void;
}

export function MyContributionsView({
  initialScope = 'mine',
  initialContributionId = null,
  initialPublicCropId = null,
  onScopeChange,
  onContributionSelect,
  onClearPublicCropFilter,
  onPendingCountChange,
  onBack,
}: MyContributionsViewProps) {
  const { user, activeProjectId } = useAuth();
  const statusFilters = isContributorTrustEnabled(user)
    ? STATUS_FILTER_ORDER
    : STATUS_FILTER_ORDER.filter((statusKey) => !LIVE_STATUS_FILTERS.has(statusKey));
  const { t, i18n } = useTranslation('crops');
  const theme = useTheme();
  const isCompactLayout = useMediaQuery(theme.breakpoints.down('lg'));
  const isLandscapePhone = useMediaQuery(
    `${theme.breakpoints.between('sm', 'md')} and (orientation: landscape) and (max-height: 560px)`,
  );
  const useCardList = isCompactLayout || isLandscapePhone;
  const headingId = useId();
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);

  const activeMembership = useMemo(() => {
    const memberships = user?.memberships ?? [];
    if (activeProjectId !== null) {
      return memberships.find((membership) => membership.project_id === activeProjectId) ?? null;
    }
    return memberships.length === 1 ? memberships[0] : null;
  }, [activeProjectId, user?.memberships]);

  const isProjectAdmin = activeMembership?.role === 'admin';
  const activeProjectName = activeMembership?.project_name ?? '';

  const [scope, setScope] = useState<ContributionsScope>(
    initialScope === 'project' && isProjectAdmin ? 'project' : 'mine',
  );
  const [statusFilter, setStatusFilter] = useState<CropLibraryContributionStatusFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [publicCropIdFilter, setPublicCropIdFilter] = useState<number | null>(initialPublicCropId);
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<CropLibraryContribution[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [statusCounts, setStatusCounts] = useState<CropLibraryContributionStatusCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [activeDetailId, setActiveDetailId] = useState<number | null>(initialContributionId);
  const [detail, setDetail] = useState<CropLibraryContributionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [detailReloadToken, setDetailReloadToken] = useState(0);

  const [withdrawTarget, setWithdrawTarget] = useState<CropLibraryContribution | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const listRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);

  // Sync external URL-driven props when user navigates via notifications or chips.
  useEffect(() => {
    setPublicCropIdFilter(initialPublicCropId);
    setPage(1);
  }, [initialPublicCropId]);

  useEffect(() => {
    if (initialContributionId !== null) {
      setActiveDetailId(initialContributionId);
    }
  }, [initialContributionId]);

  useEffect(() => {
    if (!isProjectAdmin && scope === 'project') {
      setScope('mine');
      onScopeChange?.('mine');
    }
  }, [isProjectAdmin, onScopeChange, scope]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const formatDate = useCallback((value?: string | null): string => {
    if (!value) return '—';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '—';
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(parsed);
  }, [locale]);

  const fetchList = useCallback(async () => {
    const requestId = ++listRequestIdRef.current;
    setLoading(true);
    setLoadError(false);
    const params = {
      status: statusFilter,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
      ...(publicCropIdFilter !== null ? { public_crop: publicCropIdFilter } : {}),
      page,
      page_size: PAGE_SIZE,
    };
    try {
      const response = scope === 'project' && isProjectAdmin
        ? await publicCropAPI.projectContributions(params)
        : await publicCropAPI.myContributions(params);
      if (requestId !== listRequestIdRef.current) return;
      setItems(response.data.results);
      setTotalCount(response.data.count);
      setStatusCounts(response.data.status_counts ?? EMPTY_COUNTS);
      if (scope === 'mine' && !debouncedSearch && publicCropIdFilter === null) {
        onPendingCountChange?.(response.data.status_counts?.pending ?? 0);
      }
    } catch {
      if (requestId !== listRequestIdRef.current) return;
      setLoadError(true);
    } finally {
      if (requestId === listRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [
    debouncedSearch,
    isProjectAdmin,
    onPendingCountChange,
    page,
    publicCropIdFilter,
    scope,
    statusFilter,
  ]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  useEffect(() => {
    if (activeDetailId === null) {
      setDetail(null);
      setDetailError(false);
      setDetailLoading(false);
      return;
    }
    const requestId = ++detailRequestIdRef.current;
    setDetailLoading(true);
    setDetailError(false);
    const loadDetail = scope === 'project' && isProjectAdmin
      ? publicCropAPI.projectContribution(activeDetailId)
      : publicCropAPI.myContribution(activeDetailId);
    loadDetail
      .then((response) => {
        if (requestId !== detailRequestIdRef.current) return;
        setDetail(response.data);
      })
      .catch(() => {
        if (requestId !== detailRequestIdRef.current) return;
        setDetail(null);
        setDetailError(true);
      })
      .finally(() => {
        if (requestId === detailRequestIdRef.current) {
          setDetailLoading(false);
        }
      });
  }, [activeDetailId, detailReloadToken, isProjectAdmin, scope]);

  const handleOpenDetail = (contributionId: number): void => {
    setActiveDetailId(contributionId);
    onContributionSelect?.(contributionId);
  };

  const handleCloseDetail = (): void => {
    setActiveDetailId(null);
    onContributionSelect?.(null);
  };

  const handleScopeSwitch = (
    _: unknown,
    nextScope: ContributionsScope | null,
  ): void => {
    if (!nextScope || nextScope === scope) return;
    setScope(nextScope);
    setStatusFilter('all');
    setPage(1);
    setActiveDetailId(null);
    onContributionSelect?.(null);
    onScopeChange?.(nextScope);
  };

  const handleConfirmWithdraw = async (): Promise<void> => {
    if (!withdrawTarget || withdrawing) return;
    setWithdrawing(true);
    try {
      const response = await publicCropAPI.withdrawContribution(withdrawTarget.id);
      if (activeDetailId === withdrawTarget.id) {
        setDetail(response.data);
      }
      setWithdrawTarget(null);
      showGlobalSnackbar({
        message: t('library.contributions.withdrawSuccess', {
          name: withdrawTarget.public_crop.label,
        }),
        severity: 'success',
      });
      await fetchList();
    } catch {
      showGlobalSnackbar({
        message: t('library.contributions.withdrawError'),
        severity: 'error',
      });
    } finally {
      setWithdrawing(false);
    }
  };

  const hasActiveFilters = statusFilter !== 'all' || Boolean(debouncedSearch) || publicCropIdFilter !== null;
  const resetFilters = (): void => {
    setStatusFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setPublicCropIdFilter(null);
    setPage(1);
    onClearPublicCropFilter?.();
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const isProjectView = scope === 'project' && isProjectAdmin;

  return (
    <Stack spacing={2} component="section" aria-labelledby={headingId} data-testid="my-contributions-view">
      {onBack ? (
        <Box>
          <Button
            size="small"
            startIcon={<ArrowBackIcon />}
            onClick={onBack}
            data-testid="my-contributions-back"
            sx={{ textTransform: 'none', ml: -1 }}
          >
            {t('library.contributions.backToLibrary')}
          </Button>
        </Box>
      ) : null}
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        sx={{ alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between' }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography component="h2" id={headingId} variant="h6">
            {isProjectView
              ? t('library.contributions.projectHeading')
              : t('library.contributions.myHeading')}
          </Typography>
          {isProjectView ? (
            <Chip
              size="small"
              variant="outlined"
              label={t('library.contributions.readOnlyBadge')}
            />
          ) : null}
        </Stack>

        {isProjectAdmin ? (
          <ToggleButtonGroup
            exclusive
            size="small"
            value={scope}
            onChange={handleScopeSwitch}
            aria-label={t('library.contributions.scopeAriaLabel')}
            sx={{
              ...segmentedToggleButtonGroupSx,
              alignSelf: { xs: 'flex-start', sm: 'auto' },
              maxWidth: '100%',
            }}
            data-testid="contributions-scope-toggle"
          >
            <ToggleButton value="mine" sx={segmentedToggleButtonSx}>
              {t('library.contributions.scope.mine')}
            </ToggleButton>
            <ToggleButton
              value="project"
              title={activeProjectName
                ? t('library.contributions.scope.projectWithName', { project: activeProjectName })
                : undefined}
              sx={segmentedToggleButtonSx}
            >
              {t('library.contributions.scope.project')}
            </ToggleButton>
          </ToggleButtonGroup>
        ) : null}
      </Stack>

      <Stack spacing={1.5}>
        <Stack
          direction="row"
          useFlexGap
          spacing={0.75}
          sx={{ flexWrap: 'wrap', alignItems: 'center' }}
          role="group"
          aria-label={t('library.contributions.statusFilterLabel')}
          data-testid="contributions-status-filters"
        >
          {statusFilters.map((statusKey) => {
            const count = statusCounts[statusKey] ?? 0;
            const selected = statusFilter === statusKey;
            return (
              <Chip
                key={statusKey}
                size="small"
                clickable
                color={selected
                  ? (statusKey === 'all' ? 'primary' : contributionStatusColor(statusKey))
                  : 'default'}
                variant={selected ? 'filled' : 'outlined'}
                label={t('library.contributions.statusChipWithCount', {
                  status: t(`library.contributions.status.${statusKey}`),
                  number: count,
                })}
                onClick={() => {
                  setStatusFilter(statusKey);
                  setPage(1);
                }}
                aria-pressed={selected}
                data-testid={`contributions-filter-${statusKey}`}
              />
            );
          })}
        </Stack>

        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
        >
          <TextField
            size="small"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={t('library.contributions.cropFilterPlaceholder')}
            aria-label={t('library.contributions.cropFilterLabel')}
            sx={{ width: { xs: '100%', sm: 320 }, maxWidth: '100%' }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchOutlinedIcon fontSize="small" color="action" />
                  </InputAdornment>
                ),
                endAdornment: searchInput ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      aria-label={t('clearSearch')}
                      onClick={() => {
                        setSearchInput('');
                        setDebouncedSearch('');
                        setPage(1);
                      }}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </InputAdornment>
                ) : null,
              },
            }}
          />
          {publicCropIdFilter !== null ? (
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              label={t('library.contributions.filteredByCropChip')}
              onDelete={() => {
                setPublicCropIdFilter(null);
                setPage(1);
                onClearPublicCropFilter?.();
              }}
              data-testid="contributions-public-crop-filter-chip"
            />
          ) : null}
        </Stack>
      </Stack>

      {loadError ? (
        <Alert
          severity="error"
          sx={loadRetryAlertSx}
          action={<LoadRetryButton disabled={loading} onClick={() => void fetchList()} />}
        >
          {t('library.contributions.loadError')}
        </Alert>
      ) : loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
          <CircularProgress size={28} />
        </Box>
      ) : items.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 3, textAlign: 'center', borderRadius: 1 }}>
          <Stack spacing={1.5} sx={{ alignItems: 'center' }}>
            <Typography variant="body1" color="text.secondary">
              {hasActiveFilters
                ? t('library.contributions.emptyFiltered')
                : isProjectView
                  ? t('library.contributions.emptyProject')
                  : t('library.contributions.emptyMine')}
            </Typography>
            {hasActiveFilters ? (
              <Button size="small" variant="outlined" onClick={resetFilters}>
                {t('library.contributions.resetFilters')}
              </Button>
            ) : null}
          </Stack>
        </Paper>
      ) : useCardList ? (
        <Stack spacing={1.25} data-testid="contributions-card-list">
          {items.map((item) => (
            <Paper
              key={item.id}
              variant="outlined"
              sx={{ p: 1.5, borderRadius: 1 }}
              data-testid={`contribution-row-${item.id}`}
            >
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
                    {item.public_crop.label}
                  </Typography>
                  <Chip
                    size="small"
                    color={contributionStatusColor(item.status)}
                    label={t(`library.contributions.status.${item.status}`)}
                  />
                </Stack>
                <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                  <Chip
                    size="small"
                    variant="outlined"
                    label={t(`library.contributions.kind.${item.kind}`)}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {formatDate(item.created_at)}
                  </Typography>
                  {isProjectView ? (
                    <Typography variant="caption" color="text.secondary">
                      {item.contributor.display_name || t('library.anonymousAuthor')}
                    </Typography>
                  ) : null}
                </Stack>
                {item.status === 'rejected' && item.review_note ? (
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {item.review_note}
                  </Typography>
                ) : null}
                {item.status === 'merged' && item.merged_into ? (
                  <Typography variant="caption" color="text.secondary">
                    {t('library.contributions.mergedShort', { id: item.merged_into.id })}
                  </Typography>
                ) : null}
                <ContributionPublicationNote item={item} />
                <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {!isProjectView && item.can_withdraw ? (
                    <Button
                      size="small"
                      color="warning"
                      variant="outlined"
                      startIcon={<UndoOutlinedIcon fontSize="small" />}
                      onClick={() => setWithdrawTarget(item)}
                      data-testid={`contribution-withdraw-${item.id}`}
                    >
                      {t('library.contributions.withdrawAction')}
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<VisibilityOutlinedIcon fontSize="small" />}
                    onClick={() => handleOpenDetail(item.id)}
                    data-testid={`contribution-open-${item.id}`}
                  >
                    {t('library.contributions.viewDetails')}
                  </Button>
                </Stack>
              </Stack>
            </Paper>
          ))}
        </Stack>
      ) : (
        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 1 }}>
          <Table size="small" aria-label={t('library.contributions.tableAriaLabel')}>
            <TableHead>
              <TableRow>
                <TableCell>{t('library.contributions.columns.crop')}</TableCell>
                <TableCell>{t('library.contributions.columns.kind')}</TableCell>
                {isProjectView ? (
                  <TableCell>{t('library.contributions.columns.contributor')}</TableCell>
                ) : null}
                <TableCell>{t('library.contributions.columns.submittedAt')}</TableCell>
                <TableCell>{t('library.contributions.columns.status')}</TableCell>
                <TableCell align="right">{t('library.contributions.columns.actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((item) => (
                <TableRow
                  key={item.id}
                  hover
                  data-testid={`contribution-row-${item.id}`}
                >
                  <TableCell>
                    <Stack spacing={0.25}>
                      <Typography variant="body2" sx={{ fontWeight: 500 }}>
                        {item.public_crop.label}
                      </Typography>
                      {item.status === 'rejected' && item.review_note ? (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: '-webkit-box',
                            WebkitLineClamp: 1,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            maxWidth: 340,
                          }}
                        >
                          {item.review_note}
                        </Typography>
                      ) : null}
                      {item.status === 'merged' && item.merged_into ? (
                        <Typography variant="caption" color="text.secondary">
                          {t('library.contributions.mergedShort', { id: item.merged_into.id })}
                        </Typography>
                      ) : null}
                      <ContributionPublicationNote item={item} />
                    </Stack>
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={t(`library.contributions.kind.${item.kind}`)}
                    />
                  </TableCell>
                  {isProjectView ? (
                    <TableCell>
                      {item.contributor.display_name || t('library.anonymousAuthor')}
                    </TableCell>
                  ) : null}
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {formatDate(item.created_at)}
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={contributionStatusColor(item.status)}
                      label={t(`library.contributions.status.${item.status}`)}
                    />
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    <Stack direction="row" spacing={0.75} sx={{ justifyContent: 'flex-end' }}>
                      {!isProjectView && item.can_withdraw ? (
                        <Button
                          size="small"
                          color="warning"
                          variant="outlined"
                          startIcon={<UndoOutlinedIcon fontSize="small" />}
                          onClick={() => setWithdrawTarget(item)}
                          data-testid={`contribution-withdraw-${item.id}`}
                        >
                          {t('library.contributions.withdrawAction')}
                        </Button>
                      ) : null}
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<VisibilityOutlinedIcon fontSize="small" />}
                        onClick={() => handleOpenDetail(item.id)}
                        data-testid={`contribution-open-${item.id}`}
                      >
                        {t('library.contributions.viewDetails')}
                      </Button>
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {totalPages > 1 ? (
        <Box sx={{ display: 'flex', justifyContent: 'center' }}>
          <Pagination
            count={totalPages}
            page={page}
            onChange={(_, nextPage) => setPage(nextPage)}
            color="primary"
            size="small"
          />
        </Box>
      ) : null}

      <ContributionDetailDialog
        open={activeDetailId !== null}
        detail={detail}
        loading={detailLoading}
        error={detailError}
        isProjectView={isProjectView}
        withdrawing={withdrawing}
        showRoutingDetails={isContributorTrustEnabled(user)}
        formatDate={formatDate}
        onClose={handleCloseDetail}
        onRetry={() => setDetailReloadToken((value) => value + 1)}
        onRequestWithdraw={(contribution) => setWithdrawTarget(contribution)}
        onOpenContribution={(targetId) => handleOpenDetail(targetId)}
      />

      <ConfirmationDialog
        open={withdrawTarget !== null}
        title={t('library.contributions.withdrawConfirmTitle')}
        message={t('library.contributions.withdrawConfirmMessage', {
          name: withdrawTarget?.public_crop.label ?? '',
        })}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('library.contributions.withdrawConfirmAction')}
        confirmButtonProps={{ color: 'warning', variant: 'contained', disabled: withdrawing }}
        cancelButtonProps={{ disabled: withdrawing }}
        onCancel={() => {
          if (!withdrawing) setWithdrawTarget(null);
        }}
        onConfirm={() => void handleConfirmWithdraw()}
      />
    </Stack>
  );
}
