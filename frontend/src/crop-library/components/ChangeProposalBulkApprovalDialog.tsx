import { useEffect, useId, useState, type ReactNode } from 'react';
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
  IconButton,
  Paper,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import CheckOutlinedIcon from '@mui/icons-material/CheckOutlined';
import CloseIcon from '@mui/icons-material/Close';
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
import { bulkApprovalItems, bulkReasonKey } from '../changeProposalBulk';
import ChangeProposalGroupReview from './ChangeProposalGroupReview';

export interface ChangeProposalBulkApprovalDialogProps {
  /** The selected proposals, in queue order. */
  proposals: PublicCropChangeProposal[];
  formatDate: (value?: string | null) => string;
  loadPreview: (proposalIds: number[]) => Promise<PublicCropBulkApprovalPreview>;
  onApprove: (items: PublicCropBulkApprovalItem[]) => Promise<PublicCropBulkApprovalResult>;
  onClose: () => void;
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
): Map<number, ItemOutcome> {
  const outcomes = new Map<number, ItemOutcome>(previews.map((preview) => [
    preview.proposal, { outcome: 'skipped', reason: preview.blocker },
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
          {/* Context only: a suggestion never changes which proposals a bulk approval takes (#2751). */}
          {proposal.ai_suggestion ? (
            <ModerationSuggestionChip marker={proposal.ai_suggestion} proposalId={proposal.id} />
          ) : null}
        </Stack>
        {status}
      </Stack>
      <Typography variant="caption" color="text.secondary">
        {t('library.moderation.contributions.proposedBy', {
          name: proposal.proposed_by_label || t('library.anonymousAuthor'),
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
  formatDate,
  loadPreview,
  onApprove,
  onClose,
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

  useEffect(() => {
    let cancelled = false;
    loadPreview(proposals.map((proposal) => proposal.id))
      .then((preview) => {
        if (cancelled) return;
        setPreviews(preview.results);
        setPhase('preview');
      })
      .catch(() => {
        if (!cancelled) setPhase('loadError');
      });
    return () => { cancelled = true; };
  }, [proposals, loadPreview, loadToken]);

  const retryLoad = (): void => {
    setPhase('loading');
    setLoadToken((token) => token + 1);
  };

  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const previewById = new Map(previews.map((preview) => [preview.proposal, preview]));
  const items = bulkApprovalItems(previews);
  const blockedCount = previews.length - items.length;
  const outcomes = result ? itemOutcomes(previews, result) : null;
  const busy = phase === 'approving';

  const approve = async (): Promise<void> => {
    setPhase('approving');
    setApproveError(false);
    try {
      setResult(await onApprove(items));
      setPhase('result');
    } catch {
      setApproveError(true);
      setPhase('preview');
    }
  };

  const close = (): void => {
    if (!busy) onClose();
  };

  const previewStatus = (preview: PublicCropBulkApprovalPreviewItem | undefined) => {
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
    return (
      <Chip size="small" color="warning" variant="outlined" label={t('library.moderation.contributions.bulk.singleReview')} />
    );
  };

  const renderPreviewItem = (proposal: PublicCropChangeProposal) => {
    const preview = previewById.get(proposal.id);
    return (
      <Paper
        key={proposal.id}
        component="section"
        variant="outlined"
        sx={{ p: 1.5, borderRadius: 1 }}
        data-testid={`bulk-preview-${proposal.id}`}
      >
        <Stack spacing={1}>
          <ProposalHeader proposal={proposal} formatDate={formatDate} status={previewStatus(preview)} />
          {preview?.eligible && preview.review ? (
            <ChangeProposalGroupReview review={preview.review} readOnly proposalStatus="pending" />
          ) : (
            <Typography variant="body2" color="text.secondary">
              {t(bulkReasonKey(preview?.blocker))}
            </Typography>
          )}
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

  const approveDisabledReason = busy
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
      <DialogTitle id={titleId} sx={{ pr: 6 }}>
        {t('library.moderation.contributions.bulk.dialogTitle')}
        <IconButton
          aria-label={t('common:actions.close')}
          onClick={close}
          disabled={busy}
          sx={{ position: 'absolute', right: 8, top: 8 }}
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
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
                skipped: result.skipped + blockedCount,
                failed: result.failed,
              })}
            </Alert>
            {proposals.map(renderResultItem)}
          </Stack>
        ) : (
          <Stack spacing={1.5}>
            <Typography variant="body2">{t('library.moderation.contributions.bulk.intro')}</Typography>
            <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: 'wrap' }} data-testid="bulk-preview-summary">
              <Chip
                size="small"
                color="success"
                label={t('library.moderation.contributions.bulk.summary.eligible', { number: items.length })}
              />
              <Chip
                size="small"
                color={blockedCount > 0 ? 'warning' : 'default'}
                label={t('library.moderation.contributions.bulk.summary.blocked', { number: blockedCount })}
              />
            </Stack>
            {approveError ? (
              <Alert severity="error">{t('library.moderation.contributions.bulk.approveError')}</Alert>
            ) : null}
            {proposals.map(renderPreviewItem)}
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
