import { useId } from 'react';
import { Alert, Box, Button, Chip, Link, Paper, Stack, Typography } from '@mui/material';
import type {
  PublicCropModerationSuggestion,
  PublicCropModerationSuggestionMarker,
  PublicCropProposalReview,
} from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { aiSuggestionLabelKey } from '../changeProposalBulk';
import { groupLabel } from '../changeProposalReview';
import { isPublicHttpUrl } from '../provenanceGroups';
import { useMeasurements } from '../../hooks/useMeasurements';

const PREFIX = 'library.moderation.contributions.aiSuggestion';

const MARKER_COLORS = {
  approve: 'success',
  approve_partial: 'warning',
  reject: 'error',
  unclear: 'default',
} as const;

/** A queue row's or bulk item's mark of an AI suggestion (#2751, #3165). */
export function ModerationSuggestionChip({
  marker,
  proposalId,
}: {
  marker: PublicCropModerationSuggestionMarker;
  proposalId: number;
}) {
  const { t } = useTranslation('crops');
  const labelKey = aiSuggestionLabelKey(marker);
  const label = t(`${PREFIX}.filter.${labelKey}`);
  return (
    <Chip
      size="small"
      variant="outlined"
      color={marker.outdated ? 'default' : MARKER_COLORS[labelKey]}
      label={marker.outdated ? t(`${PREFIX}.markerOutdated`, { label }) : label}
      data-testid={`proposal-ai-suggestion-${proposalId}`}
      // Wraps instead of widening a phone's table row past its action column.
      sx={{
        maxWidth: '100%',
        height: 'auto',
        '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.25 },
      }}
    />
  );
}

export interface ModerationSuggestionPanelProps {
  suggestion: PublicCropModerationSuggestion;
  review: PublicCropProposalReview;
  /** Also set when a recheck found the contribution changed while the dialog was open. */
  outdated: boolean;
  applied: boolean;
  /** True when the applied suggestion recommends rejecting, so the status line names only Reject. */
  appliedReject?: boolean;
  /** True when a recheck replaced the shown suggestion with a newer one before filling the form. */
  renewed?: boolean;
  busy: boolean;
  formatDate: (value?: string | null) => string;
  onUse: () => void;
}

/**
 * An AI client's suggested decision next to the review (#2751). Every text is
 * untrusted and shown as plain text; only http(s) sources become links.
 * Taking it over only fills the form: the moderator still decides.
 */
export default function ModerationSuggestionPanel({
  suggestion,
  review,
  outdated,
  applied,
  appliedReject = false,
  renewed = false,
  busy,
  formatDate,
  onUse,
}: ModerationSuggestionPanelProps) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  const titleId = useId();
  const labelKey = aiSuggestionLabelKey(suggestion);
  const groupsByKey = new Map(review.groups.map((group) => [group.key, group]));
  const groupDecisions = suggestion.group_decisions.filter((item) => groupsByKey.has(item.group));
  const useDisabledReason = busy
    ? t('common:disabledReasons.busy')
    : outdated
      ? t(`${PREFIX}.outdated`)
      : '';

  return (
    <Paper
      component="section"
      variant="outlined"
      aria-labelledby={titleId}
      data-testid="ai-suggestion-panel"
      sx={{ p: 1.5, borderRadius: 1 }}
    >
      <Stack spacing={1}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          useFlexGap
          sx={{ alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between' }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography component="h3" variant="subtitle2" id={titleId}>
              {t(`${PREFIX}.filter.${labelKey}`)}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
              {t(`${PREFIX}.meta`, {
                name: suggestion.connection_name,
                date: formatDate(suggestion.submitted_at),
              })}
            </Typography>
          </Box>
          <DisabledActionTooltip title={useDisabledReason}>
            <Button
              size="small"
              variant="outlined"
              disabled={useDisabledReason !== ''}
              onClick={onUse}
              sx={{ flexShrink: 0 }}
            >
              {t(`${PREFIX}.use`)}
            </Button>
          </DisabledActionTooltip>
        </Stack>
        {outdated ? (
          <Alert severity="warning" data-testid="ai-suggestion-outdated">{t(`${PREFIX}.outdated`)}</Alert>
        ) : renewed ? (
          <Alert severity="info" data-testid="ai-suggestion-renewed">{t(`${PREFIX}.renewed`)}</Alert>
        ) : null}
        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {suggestion.reason}
        </Typography>
        {groupDecisions.length > 0 ? (
          <Box>
            <Typography variant="caption" color="text.secondary">{t(`${PREFIX}.groups`)}</Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {groupDecisions.map((item) => (
                <Typography component="li" variant="body2" key={item.group} sx={{ overflowWrap: 'anywhere' }}>
                  {t(`${PREFIX}.groupDecision.${item.decision}`, {
                    group: groupLabel(groupsByKey.get(item.group)?.fields ?? [], t, measurements, review.growth_duration_types),
                  })}
                  {item.note ? (
                    <Box component="span" sx={{ display: 'block', whiteSpace: 'pre-wrap', color: 'text.secondary' }}>
                      {item.note}
                    </Box>
                  ) : null}
                </Typography>
              ))}
            </Box>
          </Box>
        ) : null}
        {suggestion.sources.length > 0 ? (
          <Box>
            <Typography variant="caption" color="text.secondary">{t(`${PREFIX}.sources`)}</Typography>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {suggestion.sources.map((source) => (
                <Typography component="li" variant="body2" key={source} sx={{ overflowWrap: 'anywhere' }}>
                  {isPublicHttpUrl(source) ? (
                    <Link href={source} target="_blank" rel="nofollow ugc noopener noreferrer">
                      {source}
                    </Link>
                  ) : source}
                </Typography>
              ))}
            </Box>
          </Box>
        ) : null}
        {suggestion.review_note_draft ? (
          <Box>
            <Typography variant="caption" color="text.secondary">{t(`${PREFIX}.noteDraft`)}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {suggestion.review_note_draft}
            </Typography>
          </Box>
        ) : null}
      </Stack>
      {/* Present before it is filled, so screen readers announce the takeover. */}
      <Typography
        variant="caption"
        color="text.secondary"
        role="status"
        aria-live="polite"
        sx={{ display: 'block', mt: applied ? 1 : 0 }}
      >
        {applied ? t(`${PREFIX}.${appliedReject ? 'appliedReject' : 'applied'}`) : ''}
      </Typography>
    </Paper>
  );
}
