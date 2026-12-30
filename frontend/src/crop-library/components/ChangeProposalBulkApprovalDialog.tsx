import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import CheckOutlinedIcon from '@mui/icons-material/CheckOutlined';
import CloseIcon from '@mui/icons-material/Close';
import RateReviewOutlinedIcon from '@mui/icons-material/RateReviewOutlined';
import type {
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalOutcome,
  PublicCropBulkApprovalPreview,
  PublicCropBulkApprovalPreviewItem,
  PublicCropBulkApprovalResult,
  PublicCropChangeProposal,
} from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import LoadRetryButton from '../../components/LoadRetryButton';
import { ModerationSuggestionChip } from './ModerationSuggestionPanel';
import { useTranslation } from '../../i18n';
import {
  bulkApprovalBatches,
  bulkApprovalItems,
  bulkReasonKey,
  hasDeviatingAiSuggestion,
  hasInternalNotes,
  inBulkBatches,
  mergeBulkResults,
  orderWithinEntries,
} from '../changeProposalBulk';
import ChangeProposalGroupReview from './ChangeProposalGroupReview';
import SpeciesCorrectionSummary from './SpeciesCorrectionSummary';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';

export interface ChangeProposalBulkApprovalDialogProps {
  /** The selected proposals, in the order they are listed. */
  proposals: PublicCropChangeProposal[];
  /**
   * Proposal ids in the queue's default order, if the list is sorted
   * differently: changes of one entry are still approved in that order (#3223).
   */
  approvalOrder?: number[];
  formatDate: (value?: string | null) => string;
  /** Called with at most `BULK_APPROVAL_LIMIT` ids; more are loaded in batches (#2931). */
  loadPreview: (proposalIds: number[]) => Promise<PublicCropBulkApprovalPreview>;
  /** Called per batch; `last` marks the final request of this approval. */
  onApprove: (items: PublicCropBulkApprovalItem[], last: boolean) => Promise<PublicCropBulkApprovalResult>;
  onClose: () => void;
  /** Opens the single review of a blocked proposal above this dialog (#2936). */
  onReview: (proposal: PublicCropChangeProposal) => void;
  /** Whether that single review is open; the preview reloads once it closed. */
  reviewOpen: boolean;
  /** Changes whenever a decision made outside this dialog may have changed the preview. */
  reloadKey: number;
  /** A package's "Review all" (#2931): its own title, and each eligible change can be deselected. */
  packageName?: string;
}

interface ItemOutcome {
  outcome: PublicCropBulkApprovalOutcome;
  reason: string | null;
}

type Phase = 'loading' | 'loadError' | 'preview' | 'approving' | 'result';

const OUTCOME_COLORS = { approved: 'success', skipped: 'warning', failed: 'error' } as const;

const entryLabel = (proposal: PublicCropChangeProposal): string => (
  proposal.public_crop_label || String(proposal.public_crop)
);

/**
 * Each item's outcome: the server's for the approved request, and the
 * preview's reason for the selected proposals that were left to single review.
 */
function itemOutcomes(
  previews: PublicCropBulkApprovalPreviewItem[],
  result: PublicCropBulkApprovalResult,
  deviatingIds: Set<number>,
  noteIds: Set<number>,
): Map<number, ItemOutcome> {
  // An eligible change excluded in a package review (#2931), because its
  // current AI suggestion differs from accepting everything (#3165), or
  // because it has internal moderator notes (#3166).
  const outcomes = new Map<number, ItemOutcome>(previews.map((preview) => [
    preview.proposal,
    {
      outcome: 'skipped',
      reason: preview.eligible
        ? (noteIds.has(preview.proposal)
          ? 'internal_notes'
          : deviatingIds.has(preview.proposal) ? 'ai_suggestion_deviates' : 'deselected')
        : preview.blocker,
    },
  ]));
  result.results.forEach((item) => outcomes.set(item.proposal, { outcome: item.outcome, reason: item.reason }));
  return outcomes;
}

function ProposalHeader({
  proposal,
  formatDate,
  status,
}: {
  proposal: PublicCropChangeProposal;
  formatDate: (value?: string | null) => string;
  status: ReactNode;
}) {
  const { t } = useTranslation('crops');
  const revision = proposal.revision ?? 1;
  return (
    <Stack spacing={0.5}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}
      >
        <Stack direction="row" useFlexGap spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
          <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
            {entryLabel(proposal)}
          </Typography>
          <Chip size="small" label={t(`library.moderation.contributions.kind.${proposal.kind ?? 'edit'}`)} />
          {revision > 1 ? (
            <Chip
              size="small"
              variant="outlined"
              color="info"
              label={t('library.moderation.contributions.revisionChip', { revision })}
            />
          ) : null}
          {proposal.ai_suggestion ? (
            <ModerationSuggestionChip marker={proposal.ai_suggestion} proposalId={proposal.id} />
          ) : null}
        </Stack>
        {status}
      </Stack>
      <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {t('library.moderation.contributions.proposedBy', {
          name: formatModeratedContributorLabel(t, proposal.proposed_by_label, proposal.contributor_id),
          date: formatDate(proposal.created_at),
        })}
      </Typography>
    </Stack>
  );
}

/**
 * Approves several selected proposals at once (#2394): the moderator first
 * sees the compact review of each one and which of them a bulk approval may
 * take, then approves exactly those in the state shown, and finally reads the
 * outcome of every selected proposal.
 */
export default function ChangeProposalBulkApprovalDialog({
  proposals,
  approvalOrder,
  formatDate,
  loadPreview,
  onApprove,
  onClose,
  onReview,
  reviewOpen,
  reloadKey,
  packageName,
}: ChangeProposalBulkApprovalDialogProps) {
  const { t } = useTranslation('crops');
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const titleId = useId();
  const [phase, setPhase] = useState<Phase>('loading');
  const [previews, setPreviews] = useState<PublicCropBulkApprovalPreviewItem[]>([]);
  const [result, setResult] = useState<PublicCropBulkApprovalResult | null>(null);
  const [approveError, setApproveError] = useState(false);
  const [loadToken, setLoadToken] = useState(0);
  const [deselected, setDeselected] = useState<Set<number>>(() => new Set(
    proposals
      .filter((proposal) => hasDeviatingAiSuggestion(proposal) || hasInternalNotes(proposal))
      .map((proposal) => proposal.id),
  ));
  const selectable = packageName !== undefined;
  // Proposals decided in a single review since the dialog opened.
  const [gone, setGone] = useState<Set<number>>(() => new Set());
  const [reviewCount, setReviewCount] = useState(0);
  const requestKey = `${reviewCount}:${reloadKey}:${loadToken}`;
  const [loadedKey, setLoadedKey] = useState('');
  const hasLoadedRef = useRef(false);
  // Once approving started the preview stays: the outcomes refer to it.
  const approvalStartedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<{ id: number; order: number[] } | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (reviewOpen || approvalStartedRef.current) return undefined;
    let cancelled = false;
    const load = async (): Promise<PublicCropBulkApprovalPreviewItem[]> => {
      const results: PublicCropBulkApprovalPreviewItem[] = [];
      for (const ids of inBulkBatches(proposals.map((proposal) => proposal.id))) {
        results.push(...(await loadPreview(ids)).results);
      }
      return results;
    };
    load()
      .then((results) => {
        if (cancelled) return;
        // Decided since the first load: they leave the list (#2936).
        const decided = new Set(hasLoadedRef.current
          ? results.filter((item) => item.blocker === 'not_pending').map((item) => item.proposal)
          : []);
        hasLoadedRef.current = true;
        if (decided.size === proposals.length) {
          onCloseRef.current();
          return;
        }
        setGone(decided);
        setPreviews(results.filter((item) => !decided.has(item.proposal)));
        setLoadedKey(requestKey);
        setPhase('preview');
      })
      .catch(() => {
        if (!cancelled) setPhase('loadError');
      });
    return () => { cancelled = true; };
  }, [proposals, loadPreview, requestKey, reviewOpen]);

  // Back from a single review: focus stays with the row. Once the row left the
  // list, the next one takes it, never that row's button (#2935).
  useEffect(() => {
    const origin = returnFocusRef.current;
    if (!origin || reviewOpen || loadedKey !== requestKey) return;
    returnFocusRef.current = null;
    const findRow = (id: number) => (
      contentRef.current?.querySelector<HTMLElement>(`[data-decision-row="proposal:${id}"]`)
    );
    const row = findRow(origin.id);
    const at = origin.order.indexOf(origin.id);
    // The rows after it in their former order, then those before it, nearest first.
    const neighbours = [...origin.order.slice(at + 1), ...origin.order.slice(0, at).reverse()];
    const target = row
      ? row.querySelector<HTMLElement>('[data-bulk-review]') ?? row
      : neighbours.map(findRow).find(Boolean) ?? titleRef.current;
    target?.focus({ preventScroll: true });
  }, [loadedKey, requestKey, reviewOpen, previews]);

  const retryLoad = (): void => {
    setPhase('loading');
    setLoadToken((token) => token + 1);
  };

  const listed = proposals.filter((proposal) => !gone.has(proposal.id));
  const reloading = phase === 'preview' && loadedKey !== requestKey;
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const previewById = new Map(previews.map((preview) => [preview.proposal, preview]));
  const deviatingIds = new Set(proposals.filter(hasDeviatingAiSuggestion).map((proposal) => proposal.id));
  const noteIds = new Set(proposals.filter(hasInternalNotes).map((proposal) => proposal.id));
  const eligibleItems = bulkApprovalItems(previews);
  const items = eligibleItems.filter((item) => !deselected.has(item.proposal));
  const blockedCount = previews.length - eligibleItems.length;
  const deselectedCount = eligibleItems.length - items.length;
  const excludedWarningCount = eligibleItems.filter(
    (item) => (deviatingIds.has(item.proposal) || noteIds.has(item.proposal)) && deselected.has(item.proposal),
  ).length;
  const outcomes = result ? itemOutcomes(previews, result, deviatingIds, noteIds) : null;
  const busy = phase === 'approving';

  const approve = async (): Promise<void> => {
    approvalStartedRef.current = true;
    setPhase('approving');
    setApproveError(false);
    try {
      const entryOf = (item: PublicCropBulkApprovalItem): number => (
        byId.get(item.proposal)?.public_crop ?? -item.proposal
      );
      const batches = bulkApprovalBatches(
        approvalOrder ? orderWithinEntries(items, entryOf, (item) => approvalOrder.indexOf(item.proposal)) : items,
        entryOf,
      );
      const results: PublicCropBulkApprovalResult[] = [];
      for (const [index, batch] of batches.entries()) {
        results.push(await onApprove(batch, index === batches.length - 1));
      }
      setResult(mergeBulkResults(results));
      setPhase('result');
    } catch {
      approvalStartedRef.current = false;
      setApproveError(true);
      setPhase('preview');
    }
  };

  const close = (): void => {
    if (!busy) onClose();
  };

  const toggleDeselected = (proposalId: number): void => {
    setDeselected((previous) => {
      const next = new Set(previous);
      if (next.has(proposalId)) next.delete(proposalId);
      else next.add(proposalId);
      return next;
    });
  };

  const openReview = (proposal: PublicCropChangeProposal): void => {
    returnFocusRef.current = { id: proposal.id, order: listed.map((item) => item.id) };
    setReviewCount((count) => count + 1);
    onReview(proposal);
  };

  const reviewButton = (proposal: PublicCropChangeProposal) => (
    <Button
      size="small"
      variant="outlined"
      startIcon={<RateReviewOutlinedIcon />}
      disabled={busy}
      onClick={() => openReview(proposal)}
      aria-label={t('library.moderation.contributions.bulk.reviewEntry', { name: entryLabel(proposal) })}
      data-bulk-review
      sx={{ flexShrink: 0 }}
    >
      {t('library.moderation.contributions.review')}
    </Button>
  );

  const previewStatus = (
    proposal: PublicCropChangeProposal,
    preview: PublicCropBulkApprovalPreviewItem | undefined,
    deviating: boolean,
    included: boolean,
  ) => {
    if (preview?.eligible && !included) {
      return deviating ? (
        <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Chip size="small" variant="outlined" label={t('library.moderation.contributions.bulk.excluded')} />
          {reviewButton(proposal)}
        </Stack>
      ) : (
        <Chip size="small" variant="outlined" label={t('library.moderation.contributions.bulk.excluded')} />
      );
    }
    if (preview?.eligible) {
      const parent = preview.depends_on !== null ? byId.get(preview.depends_on) : undefined;
      return (
        <Chip
          size="small"
          color="success"
          variant="outlined"
          icon={<CheckOutlinedIcon />}
          label={parent
            ? t('library.moderation.contributions.bulk.afterParent', { name: entryLabel(parent) })
            : t('library.moderation.contributions.bulk.willApprove')}
        />
      );
    }
    if (preview?.blocker === 'not_pending') return null;
    return reviewButton(proposal);
  };

  const renderPreviewItem = (proposal: PublicCropChangeProposal) => {
    const preview = previewById.get(proposal.id);
    const correction = preview?.review?.species_correction;
    const deviating = deviatingIds.has(proposal.id);
    const hasNotes = noteIds.has(proposal.id);
    const needsWarningReview = deviating || hasNotes;
    const included = !deselected.has(proposal.id);
    const showCheckbox = Boolean(preview?.eligible && (selectable || needsWarningReview));
    return (
      <Paper
        key={proposal.id}
        component="section"
        variant="outlined"
        data-testid={`bulk-preview-${proposal.id}`}
        data-decision-row={`proposal:${proposal.id}`}
        aria-label={entryLabel(proposal)}
        tabIndex={-1}
        sx={{ p: 1.5, borderRadius: 1 }}
      >
        <Stack spacing={1}>
          <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start' }}>
            {showCheckbox ? (
              <Checkbox
                checked={included}
                disabled={busy}
                onChange={() => toggleDeselected(proposal.id)}
                sx={{ mt: -0.5, ml: -1 }}
                slotProps={{ input: {
                  'aria-label': t('library.moderation.contributions.bulk.include', { name: entryLabel(proposal) }),
                } }}
              />
            ) : null}
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <ProposalHeader
                proposal={proposal}
                formatDate={formatDate}
                status={previewStatus(proposal, preview, needsWarningReview, included)}
              />
            </Box>
          </Stack>
          {preview?.eligible ? (
            <>
              {hasNotes ? (
                <Typography variant="body2" color="text.secondary" data-testid={`bulk-notes-reason-${proposal.id}`}>
                  {t(bulkReasonKey('internal_notes'))}
                </Typography>
              ) : null}
              {deviating ? (
                <Typography variant="body2" color="text.secondary" data-testid={`bulk-deviating-reason-${proposal.id}`}>
                  {t(bulkReasonKey('ai_suggestion_deviates'))}
                </Typography>
              ) : null}
            </>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {t(bulkReasonKey(preview?.blocker))}
            </Typography>
          )}
          {correction ? <SpeciesCorrectionSummary correction={correction} /> : null}
          {preview?.review && preview.review.groups.length > 0 && (preview.eligible || selectable) ? (
            <ChangeProposalGroupReview review={preview.review} readOnly proposalStatus="pending" />
          ) : null}
        </Stack>
      </Paper>
    );
  };

  const renderResultItem = (proposal: PublicCropChangeProposal) => {
    const outcome = outcomes?.get(proposal.id) ?? { outcome: 'skipped' as const, reason: 'not_pending' };
    return (
      <Paper
        key={proposal.id}
        component="section"
        variant="outlined"
        sx={{ p: 1.5, borderRadius: 1 }}
        data-testid={`bulk-result-${proposal.id}`}
      >
        <Stack spacing={0.5}>
          <ProposalHeader
            proposal={proposal}
            formatDate={formatDate}
            status={(
              <Chip
                size="small"
                color={OUTCOME_COLORS[outcome.outcome]}
                label={t(`library.moderation.contributions.bulk.outcome.${outcome.outcome}`)}
              />
            )}
          />
          {outcome.outcome === 'approved' ? null : (
            <Typography variant="body2" color="text.secondary">{t(bulkReasonKey(outcome.reason))}</Typography>
          )}
        </Stack>
      </Paper>
    );
  };

  const approveDisabledReason = busy || reloading
    ? t('common:disabledReasons.busy')
    : items.length === 0
      ? t('library.moderation.contributions.bulk.noneEligible')
      : '';

  return (
    <Dialog
      open
      onClose={close}
      fullWidth
      maxWidth="md"
      fullScreen={isMobile}
      aria-labelledby={titleId}
      data-testid="bulk-approval-dialog"
    >
      <DialogTitle id={titleId} ref={titleRef} tabIndex={-1} sx={{ pr: 6 }}>
        {packageName !== undefined
          ? t('library.moderation.contributions.packages.reviewTitle', { name: packageName })
          : t('library.moderation.contributions.bulk.dialogTitle')}
        <IconButton
          aria-label={t('common:actions.close')}
          onClick={close}
          disabled={busy}
          sx={{ position: 'absolute', right: 8, top: 8 }}
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers ref={contentRef}>
        {phase === 'loading' ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={28} aria-label={t('library.moderation.contributions.bulk.loading')} />
          </Box>
        ) : phase === 'loadError' ? (
          <Alert
            severity="error"
            action={<LoadRetryButton onClick={retryLoad} />}
          >
            {t('library.moderation.contributions.bulk.loadError')}
          </Alert>
        ) : phase === 'result' && result ? (
          <Stack spacing={1.5}>
            <Alert severity={result.skipped + result.failed === 0 ? 'success' : 'warning'} role="status">
              {t('library.moderation.contributions.bulk.resultSummary', {
                approved: result.approved,
                skipped: result.skipped + blockedCount + deselectedCount,
                failed: result.failed,
              })}
            </Alert>
            {listed.map(renderResultItem)}
          </Stack>
        ) : (
          <Stack spacing={1.5}>
            <Typography variant="body2">
              {selectable
                ? t('library.moderation.contributions.packages.reviewIntro')
                : t('library.moderation.contributions.bulk.intro')}
            </Typography>
            <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: 'wrap' }} data-testid="bulk-preview-summary">
              <Chip
                size="small"
                color="success"
                label={t('library.moderation.contributions.bulk.summary.eligible', { number: items.length })}
              />
              <Chip
                size="small"
                color={blockedCount + excludedWarningCount > 0 ? 'warning' : 'default'}
                label={t('library.moderation.contributions.bulk.summary.blocked', {
                  number: blockedCount + excludedWarningCount,
                })}
              />
            </Stack>
            {approveError ? (
              <Alert severity="error">{t('library.moderation.contributions.bulk.approveError')}</Alert>
            ) : null}
            {listed.map(renderPreviewItem)}
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        {phase === 'result' ? (
          <Button variant="contained" onClick={close}>{t('common:actions.close')}</Button>
        ) : (
          <>
            <Button onClick={close} disabled={busy}>{t('library.moderation.cancel')}</Button>
            {phase === 'preview' || phase === 'approving' ? (
              <DisabledActionTooltip title={approveDisabledReason}>
                <Button
                  variant="contained"
                  startIcon={<CheckOutlinedIcon />}
                  disabled={approveDisabledReason !== ''}
                  onClick={() => void approve()}
                >
                  {busy
                    ? t('library.moderation.saving')
                    : selectable
                      ? t('library.moderation.contributions.packages.confirmAll', { count: items.length })
                      : t('library.moderation.contributions.bulk.confirm', { count: items.length })}
                </Button>
              </DisabledActionTooltip>
            ) : null}
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
