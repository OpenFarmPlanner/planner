import { useId, useRef, useState, type MouseEvent } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router';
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
  Divider,
  IconButton,
  Paper,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import CloseIcon from '@mui/icons-material/Close';
import OpenInNewOutlinedIcon from '@mui/icons-material/OpenInNewOutlined';
import UndoOutlinedIcon from '@mui/icons-material/UndoOutlined';
import type { CropLibraryContributionDetail } from '../../api/types';
import { useTranslation } from '../../i18n';
import {
  CONTRIBUTOR_REVIEW_REASONS,
  LIVE_ROUTING_REASONS,
  extractRoutingReasons,
} from '../routingReasons';
import ChangeProposalGroupReview from './ChangeProposalGroupReview';
import ContributionDecisionSummary from './ContributionDecisionSummary';
import ContributionMessageThread from './ContributionMessageThread';
import { contributionStatusColor } from './contributionStatus';
import DiscardChangesConfirmation from './DiscardChangesConfirmation';

export interface ContributionDetailDialogProps {
  open: boolean;
  detail: CropLibraryContributionDetail | null;
  loading: boolean;
  error: boolean;
  isProjectView: boolean;
  withdrawing: boolean;
  showRoutingDetails?: boolean;
  formatDate: (value?: string | null) => string;
  onClose: () => void;
  onRetry: () => void;
  onRequestWithdraw: (contribution: CropLibraryContributionDetail) => void;
  onOpenContribution?: (contributionId: number) => void;
}

export function ContributionDetailDialog({
  open,
  detail,
  loading,
  error,
  isProjectView,
  withdrawing,
  showRoutingDetails = false,
  formatDate,
  onClose,
  onRetry,
  onRequestWithdraw,
  onOpenContribution,
}: ContributionDetailDialogProps) {
  const { t } = useTranslation('crops');
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const titleId = useId();
  const navigate = useNavigate();
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const [replyDirty, setReplyDirty] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<{ run: () => void } | null>(null);

  /** Leaves the shown contribution, asking first while a reply is unsent (#3390). */
  const leave = (run: () => void): void => {
    if (!replyDirty) {
      run();
      return;
    }
    replyInputRef.current?.focus();
    setPendingLeave({ run });
  };

  const openLibraryEntry = (event: MouseEvent, path: string): void => {
    if (!replyDirty) {
      onClose();
      return;
    }
    // A new tab or window leaves this dialog and its text where they are.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    leave(() => {
      onClose();
      navigate(path);
    });
  };

  const canOpenLibraryEntry = detail?.public_crop.status === 'published';
  const showWithdrawButton = Boolean(detail && !isProjectView && detail.can_withdraw);
  const liveReasons = showRoutingDetails && (detail?.status === 'live' || detail?.status === 'reverted')
    ? extractRoutingReasons(detail.routing, LIVE_ROUTING_REASONS, 'live')
    : [];
  const reviewReasons = showRoutingDetails && detail?.status === 'pending'
    ? extractRoutingReasons(detail.routing, CONTRIBUTOR_REVIEW_REASONS, 'review')
    : [];

  return (
    <Dialog
      open={open}
      onClose={(_event, reason) => {
        if (withdrawing || (reason === 'backdropClick' && replyDirty)) return;
        leave(onClose);
      }}
      fullWidth
      maxWidth="md"
      fullScreen={isMobile}
      aria-labelledby={titleId}
      data-testid="contribution-detail-dialog"
    >
      <DialogTitle id={titleId} sx={{ pr: 6 }}>
        {detail
          ? detail.public_crop.label || t('library.contributions.detailTitle')
          : t('library.contributions.detailTitle')}
        <IconButton
          aria-label={t('common:actions.close')}
          onClick={() => leave(onClose)}
          disabled={withdrawing}
          sx={{ position: 'absolute', right: 8, top: 8 }}
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={28} />
          </Box>
        ) : error || !detail ? (
          <Alert
            severity="error"
            action={(
              <Button color="inherit" size="small" onClick={onRetry}>
                {t('common:runtime.retryAction')}
              </Button>
            )}
          >
            {t('library.contributions.detailLoadError')}
          </Alert>
        ) : (
          <Stack spacing={2}>
            <Stack
              direction="row"
              useFlexGap
              spacing={0.75}
              sx={{ flexWrap: 'wrap', alignItems: 'center' }}
            >
              <Chip
                size="small"
                color={contributionStatusColor(detail.status)}
                label={t(`library.contributions.status.${detail.status}`)}
                data-testid="contribution-detail-status"
              />
              <Chip
                size="small"
                variant="outlined"
                label={t(`library.contributions.kind.${detail.kind}`)}
              />
              {detail.origin_api ? (
                <Chip
                  size="small"
                  variant="outlined"
                  label={t('library.moderation.contributions.origin.api')}
                />
              ) : null}
              {detail.source_project ? (
                <Chip
                  size="small"
                  variant="outlined"
                  label={detail.source_project.name}
                />
              ) : null}
            </Stack>

            <Stack spacing={0.5}>
              <Typography variant="body2" color="text.secondary">
                {t('library.contributions.submittedAt', {
                  date: formatDate(detail.created_at),
                })}
              </Typography>
              {detail.values_updated_at ? (
                <Typography variant="body2" color="text.secondary">
                  {t('library.contributions.updatedAt', {
                    date: formatDate(detail.values_updated_at),
                  })}
                </Typography>
              ) : null}
              {isProjectView ? (
                <Typography variant="body2" color="text.secondary">
                  {t('library.contributions.submittedBy', {
                    name: detail.contributor.display_name || t('library.anonymousAuthor'),
                  })}
                </Typography>
              ) : null}
              {detail.reviewed_at ? (
                <Typography variant="body2" color="text.secondary">
                  {detail.reviewer?.display_name
                    ? t('library.contributions.reviewedAtBy', {
                      date: formatDate(detail.reviewed_at),
                      name: detail.reviewer.display_name,
                    })
                    : t('library.contributions.reviewedAt', {
                      date: formatDate(detail.reviewed_at),
                    })}
                </Typography>
              ) : null}
              {detail.withdrawn_at ? (
                <Typography variant="body2" color="text.secondary">
                  {t('library.contributions.withdrawnAt', {
                    date: formatDate(detail.withdrawn_at),
                  })}
                </Typography>
              ) : null}
              {detail.restore_version ? (
                <Typography variant="body2" color="text.secondary">
                  {t('library.moderation.contributions.dialogIntroRestore', {
                    name: detail.public_crop.label,
                    version: detail.restore_version,
                  })}
                </Typography>
              ) : null}
            </Stack>

            {detail.status === 'live' || detail.status === 'reverted' ? (
              <Alert severity="info" data-testid="contribution-live-notice">
                {detail.status === 'live'
                  ? t('library.contributions.liveMessage')
                  : t('library.contributions.revertedMessage', {
                    date: detail.reverted_at ? formatDate(detail.reverted_at) : '',
                  })}
              </Alert>
            ) : null}
            {liveReasons.length > 0 ? (
              <Typography variant="body2" color="text.secondary" data-testid="contribution-live-reasons">
                {t('library.contributions.liveReasons', {
                  reasons: liveReasons
                    .map((reason) => t(`library.contributions.liveReason.${reason}`))
                    .join(', '),
                })}
              </Typography>
            ) : null}
            {reviewReasons.length > 0 ? (
              <Typography variant="body2" color="text.secondary" data-testid="contribution-review-reasons">
                {t('library.moderation.contributions.reviewReasons', {
                  reasons: reviewReasons
                    .map((reason) => t(`library.moderation.contributions.reviewReason.${reason}`))
                    .join(', '),
                })}
              </Typography>
            ) : null}
            {detail.paired_contribution ? (
              <Alert
                severity="info"
                data-testid="contribution-paired-notice"
                action={onOpenContribution ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => leave(() => onOpenContribution(detail.paired_contribution!.id))}
                  >
                    {t('library.contributions.openPaired')}
                  </Button>
                ) : undefined}
              >
                {t(
                  detail.status === 'live' || detail.status === 'reverted'
                    ? 'library.contributions.pairedQueuedMessage'
                    : 'library.contributions.pairedLiveMessage',
                  { id: detail.paired_contribution.id },
                )}
              </Alert>
            ) : null}

            {detail.status === 'closed' ? (
              <Alert severity="info" data-testid="contribution-closed-notice">
                {t('library.contributions.closedEntryWithdrawnMessage')}
              </Alert>
            ) : null}

            {detail.status === 'merged' && detail.merged_into ? (
              <Alert
                severity="info"
                data-testid="contribution-merged-notice"
                action={onOpenContribution ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => leave(() => onOpenContribution(detail.merged_into!.id))}
                  >
                    {t('library.contributions.openMergedTarget')}
                  </Button>
                ) : undefined}
              >
                {t('library.contributions.mergedIntoMessage', {
                  id: detail.merged_into.id,
                  entry: detail.merged_into.public_crop_label,
                })}
              </Alert>
            ) : null}

            {isProjectView ? (
              detail.review_note || detail.status === 'partially_approved' ? (
                <Paper
                  variant="outlined"
                  sx={{ p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}
                  data-testid="contribution-moderator-comment"
                >
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
                    {t('library.contributions.moderatorCommentLabel')}
                  </Typography>
                  <ContributionDecisionSummary
                    status={detail.status}
                    groups={detail.group_decisions}
                    note={detail.review_note ?? ''}
                  />
                </Paper>
              ) : null
            ) : (
              // The contributor's own view shows the decision inside the
              // conversation with the moderators, at its place in time (#2753).
              <ContributionMessageThread
                key={detail.id}
                role="contributor"
                contributionId={detail.id}
                disabled={withdrawing}
                onDirtyChange={setReplyDirty}
                inputRef={replyInputRef}
              />
            )}

            <Divider />

            <Stack spacing={1}>
              <Typography component="h3" variant="subtitle2">
                {t('library.contributions.diffHeading')}
              </Typography>
              {detail.review && detail.review.groups.length > 0 ? (
                <ChangeProposalGroupReview
                  review={detail.review}
                  readOnly
                  proposalStatus={detail.status}
                />
              ) : (
                <Typography variant="body2" color="text.secondary">
                  {t('library.moderation.contributions.noFieldChanges')}
                </Typography>
              )}
            </Stack>
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: 2, py: 1.5 }}>
        {canOpenLibraryEntry && detail ? (
          <Button
            component={RouterLink}
            to={`/app/crop-library?cropId=${detail.public_crop.id}`}
            onClick={(event) => openLibraryEntry(event, `/app/crop-library?cropId=${detail.public_crop.id}`)}
            size="small"
            variant="outlined"
            startIcon={<OpenInNewOutlinedIcon fontSize="small" />}
            data-testid="contribution-open-library-entry"
          >
            {t('library.contributions.openLibraryEntry')}
          </Button>
        ) : null}
        <Box sx={{ flex: 1 }} />
        {showWithdrawButton && detail ? (
          <Button
            color="warning"
            variant="outlined"
            size="small"
            startIcon={<UndoOutlinedIcon fontSize="small" />}
            disabled={withdrawing}
            onClick={() => onRequestWithdraw(detail)}
            data-testid="contribution-detail-withdraw"
          >
            {t('library.contributions.withdrawAction')}
          </Button>
        ) : null}
        <Button onClick={() => leave(onClose)} disabled={withdrawing} size="small">
          {t('common:actions.close')}
        </Button>
      </DialogActions>
      <DiscardChangesConfirmation
        open={pendingLeave !== null}
        onKeep={() => setPendingLeave(null)}
        onDiscard={() => {
          setPendingLeave(null);
          pendingLeave?.run();
        }}
      />
    </Dialog>
  );
}
