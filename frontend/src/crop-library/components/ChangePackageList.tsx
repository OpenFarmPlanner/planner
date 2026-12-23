import { useId, useState } from 'react';
import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import RateReviewOutlinedIcon from '@mui/icons-material/RateReviewOutlined';
import type { PublicCropChangePackage, PublicCropChangeProposal } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';

const PREFIX = 'library.moderation.contributions.packages';

export interface ChangePackageListProps {
  packages: PublicCropChangePackage[];
  busy: boolean;
  formatDate: (value?: string | null) => string;
  /** "Review all": the compact review of every change, then "Confirm all". */
  onReviewAll: (changePackage: PublicCropChangePackage) => void;
  /** Opens one change in the single review. */
  onReviewChange: (proposal: PublicCropChangeProposal) => void;
  /** The preparer withdraws the remaining changes. */
  onDiscard: (changePackage: PublicCropChangePackage) => Promise<void>;
}

const changeLabel = (proposal: PublicCropChangeProposal): string => (
  proposal.public_crop_label || String(proposal.public_crop)
);

function PackageRow({
  changePackage,
  busy,
  formatDate,
  onReviewAll,
  onReviewChange,
  onDiscardRequest,
}: Omit<ChangePackageListProps, 'packages' | 'onDiscard'> & {
  changePackage: PublicCropChangePackage;
  onDiscardRequest: () => void;
}) {
  const { t } = useTranslation('crops');
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const busyReason = busy ? t('common:disabledReasons.busy') : '';
  const name = changePackage.token_name || changePackage.token_prefix;
  return (
    <Paper
      component="section"
      variant="outlined"
      sx={{ p: 1.5, borderRadius: 1 }}
      aria-label={t(`${PREFIX}.ariaLabel`, { name })}
      data-testid={`change-package-${changePackage.id}`}
      data-decision-row={`package:${changePackage.id}`}
      tabIndex={-1}
    >
      {/* Side by side only from md: narrower rows squeeze the package name. */}
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={1}
        useFlexGap
        sx={{ alignItems: { xs: 'stretch', md: 'center' }, justifyContent: 'space-between' }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
              {name}
            </Typography>
            <Chip size="small" color="info" variant="outlined" label={t(`${PREFIX}.chip`)} />
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {t(`${PREFIX}.meta`, {
              name: changePackage.prepared_by_label || t('library.anonymousAuthor'),
              date: formatDate(changePackage.created_at),
              count: changePackage.pending_count,
            })}
          </Typography>
        </Box>
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{ flexWrap: 'wrap', justifyContent: { xs: 'flex-start', md: 'flex-end' }, flexShrink: 0 }}
        >
          <Button
            size="small"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-controls={listId}
            endIcon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          >
            {expanded ? t(`${PREFIX}.hideChanges`) : t(`${PREFIX}.showChanges`)}
          </Button>
          {changePackage.is_mine ? (
            <DisabledActionTooltip title={busyReason}>
              <Button
                size="small"
                color="error"
                startIcon={<DeleteOutlineOutlinedIcon />}
                disabled={busy}
                onClick={onDiscardRequest}
              >
                {t(`${PREFIX}.discard`)}
              </Button>
            </DisabledActionTooltip>
          ) : null}
          <DisabledActionTooltip title={busyReason}>
            <Button
              size="small"
              variant="contained"
              startIcon={<RateReviewOutlinedIcon />}
              disabled={busy}
              onClick={() => onReviewAll(changePackage)}
            >
              {t(`${PREFIX}.reviewAll`)}
            </Button>
          </DisabledActionTooltip>
        </Stack>
      </Stack>
      {expanded ? (
        <Stack component="ul" id={listId} spacing={0.5} sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}>
          {changePackage.proposals.map((proposal) => (
            <Stack
              component="li"
              key={proposal.id}
              data-decision-row={`proposal:${proposal.id}`}
              aria-label={changeLabel(proposal)}
              tabIndex={-1}
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
            >
              <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{changeLabel(proposal)}</Typography>
                <Chip size="small" label={t(`library.moderation.contributions.kind.${proposal.kind ?? 'edit'}`)} />
                {proposal.species_correction ? (
                  <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {t(`${PREFIX}.correctionTo`, { name: proposal.species_correction.crop_species_name })}
                  </Typography>
                ) : null}
              </Stack>
              <DisabledActionTooltip title={busyReason}>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={busy}
                  onClick={() => onReviewChange(proposal)}
                >
                  {t('library.moderation.contributions.review')}
                </Button>
              </DisabledActionTooltip>
            </Stack>
          ))}
        </Stack>
      ) : null}
    </Paper>
  );
}

/**
 * The packages of changes that moderators' API tokens prepared (#2931), at the
 * top of the pending contributions. A moderator confirms a package with
 * "Review all", or opens its changes one by one; its preparer may discard it.
 */
export default function ChangePackageList({
  packages,
  busy,
  formatDate,
  onReviewAll,
  onReviewChange,
  onDiscard,
}: ChangePackageListProps) {
  const { t } = useTranslation('crops');
  const [discarding, setDiscarding] = useState<PublicCropChangePackage | null>(null);
  if (packages.length === 0) return null;
  return (
    <Stack spacing={1} sx={{ mb: 2 }} data-testid="change-packages">
      {packages.map((changePackage) => (
        <PackageRow
          key={changePackage.id}
          changePackage={changePackage}
          busy={busy}
          formatDate={formatDate}
          onReviewAll={onReviewAll}
          onReviewChange={onReviewChange}
          onDiscardRequest={() => setDiscarding(changePackage)}
        />
      ))}
      <ConfirmationDialog
        open={discarding !== null}
        title={t(`${PREFIX}.discardTitle`)}
        message={t(`${PREFIX}.discardMessage`, { count: discarding?.pending_count ?? 0 })}
        cancelLabel={t('library.moderation.cancel')}
        confirmLabel={t(`${PREFIX}.discardConfirm`)}
        confirmButtonProps={{ color: 'error', variant: 'contained', disabled: busy }}
        onCancel={() => setDiscarding(null)}
        onConfirm={() => {
          const target = discarding;
          setDiscarding(null);
          if (target) void onDiscard(target);
        }}
      />
    </Stack>
  );
}
