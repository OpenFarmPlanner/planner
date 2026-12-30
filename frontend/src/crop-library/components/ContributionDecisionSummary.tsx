import { Stack, Typography } from '@mui/material';
import type { PublicCropChangeProposalStatus } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatGroupOutcomes } from '../../notifications/notificationDisplay';

export interface ContributionDecisionSummaryProps {
  status: PublicCropChangeProposalStatus | null;
  /** The recorded field-group decisions; only a partial approval lists them. */
  groups: unknown;
  /** The moderator's general note, shown verbatim; may be empty. */
  note: string;
  /** Whether to show the status heading above the per-field outcomes. */
  showStatusHeading?: boolean;
}

const TEXT_SX = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;

/**
 * The moderator's decision on a contribution (#3233): for a partial approval
 * the status and the outcome per field, worded like the notification, then
 * the general note. A complete decision shows the note only.
 */
export default function ContributionDecisionSummary({
  status,
  groups,
  note,
  showStatusHeading = true,
}: ContributionDecisionSummaryProps) {
  const { t } = useTranslation('crops');
  const { t: tNotifications } = useTranslation('notifications');
  const partial = status === 'partially_approved';
  const outcomes = partial ? formatGroupOutcomes(groups, tNotifications, t) : [];

  return (
    <Stack spacing={0.5}>
      {partial && showStatusHeading ? (
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {t('library.contributions.status.partially_approved')}
        </Typography>
      ) : null}
      {outcomes.map((outcome) => (
        <Typography key={outcome} variant="body2" sx={TEXT_SX}>
          {outcome}
        </Typography>
      ))}
      {note ? (
        <Typography variant="body2" sx={TEXT_SX}>
          {note}
        </Typography>
      ) : null}
    </Stack>
  );
}
