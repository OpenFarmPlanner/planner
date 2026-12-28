import type { ReactNode } from 'react';
import { Box, Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import CheckOutlinedIcon from '@mui/icons-material/CheckOutlined';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import {
  BULK_APPROVAL_LIMIT,
  type QueueAiSuggestionFilter,
  type QueueContributorOption,
  type QueueCropOption,
  type QueueFilters,
  type QueueSubmittedFilter,
} from '../changeProposalBulk';

/** Select value for "no filter"; contributor values are prefixed, since anonymous is `''`. */
const ALL = '__all__';
const CONTRIBUTOR_PREFIX = 'contributor:';
const SUBMITTED_OPTIONS: QueueSubmittedFilter[] = ['last7', 'last30', 'older30'];
const KIND_OPTIONS = ['edit', 'new_publish'] as const;
const AI_SUGGESTION_OPTIONS: QueueAiSuggestionFilter[] = ['approve', 'approve_partial', 'reject', 'unclear', 'none'];

export interface ChangeProposalQueueToolbarProps {
  filters: QueueFilters;
  contributors: QueueContributorOption[];
  crops: QueueCropOption[];
  selectedCount: number;
  busy: boolean;
  showBulkActions?: boolean;
  /** Offers the AI suggestion filter, in the pending view (#2751). */
  showAiSuggestionFilter?: boolean;
  onFiltersChange: (filters: QueueFilters) => void;
  onBulkApprove: () => void;
  /** The "Sort by" field of narrow windows, after the filters (#3223). */
  sortControl?: ReactNode;
}

/** Filters of the contributions queue and its bulk approval action (#2394). */
export default function ChangeProposalQueueToolbar({
  filters,
  contributors,
  crops,
  selectedCount,
  busy,
  showBulkActions = true,
  showAiSuggestionFilter = false,
  onFiltersChange,
  onBulkApprove,
  sortControl,
}: ChangeProposalQueueToolbarProps) {
  const { t } = useTranslation('crops');
  const prefix = 'library.moderation.contributions';
  const bulkDisabledReason = busy
    ? t('common:disabledReasons.busy')
    : selectedCount === 0
      ? t(`${prefix}.bulk.noneSelected`)
      : selectedCount > BULK_APPROVAL_LIMIT
        ? t(`${prefix}.bulk.overLimit`, { limit: BULK_APPROVAL_LIMIT })
        : '';
  const allLabel = t(`${prefix}.filters.all`);

  return (
    <Stack spacing={1.5} sx={{ mb: 1.5 }}>
      <Box
        sx={{
          display: 'grid',
          gap: 1,
          gridTemplateColumns: {
            xs: 'repeat(2, minmax(0, 1fr))',
            md: `repeat(${showAiSuggestionFilter ? 5 : 4}, minmax(0, 220px))`,
          },
        }}
      >
        <TextField
          select
          size="small"
          label={t(`${prefix}.filters.contributor`)}
          value={filters.contributor === null ? ALL : `${CONTRIBUTOR_PREFIX}${filters.contributor}`}
          onChange={(event) => onFiltersChange({
            ...filters,
            contributor: event.target.value === ALL ? null : event.target.value.slice(CONTRIBUTOR_PREFIX.length),
          })}
        >
          <MenuItem value={ALL}>{allLabel}</MenuItem>
          {contributors.map((contributor) => (
            <MenuItem key={contributor.key} value={`${CONTRIBUTOR_PREFIX}${contributor.key}`}>
              {contributor.label}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label={t(`${prefix}.columns.kind`)}
          value={filters.kind || ALL}
          onChange={(event) => onFiltersChange({
            ...filters,
            kind: event.target.value === ALL ? '' : event.target.value as QueueFilters['kind'],
          })}
        >
          <MenuItem value={ALL}>{allLabel}</MenuItem>
          {KIND_OPTIONS.map((kind) => (
            <MenuItem key={kind} value={kind}>{t(`${prefix}.kind.${kind}`)}</MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label={t(`${prefix}.filters.crop`)}
          value={filters.crop || ALL}
          onChange={(event) => onFiltersChange({
            ...filters,
            crop: event.target.value === ALL ? '' : event.target.value,
          })}
        >
          <MenuItem value={ALL}>{allLabel}</MenuItem>
          {crops.map((crop) => <MenuItem key={crop.key} value={crop.key}>{crop.label}</MenuItem>)}
        </TextField>
        <TextField
          select
          size="small"
          label={t(`${prefix}.filters.submitted`)}
          value={filters.submitted || ALL}
          onChange={(event) => onFiltersChange({
            ...filters,
            submitted: event.target.value === ALL ? '' : event.target.value as QueueSubmittedFilter,
          })}
        >
          <MenuItem value={ALL}>{allLabel}</MenuItem>
          {SUBMITTED_OPTIONS.map((option) => (
            <MenuItem key={option} value={option}>{t(`${prefix}.filters.submittedOptions.${option}`)}</MenuItem>
          ))}
        </TextField>
        {showAiSuggestionFilter ? (
          <TextField
            select
            size="small"
            label={t(`${prefix}.filters.aiSuggestion`)}
            value={filters.aiSuggestion || ALL}
            onChange={(event) => onFiltersChange({
              ...filters,
              aiSuggestion: event.target.value === ALL ? '' : event.target.value as QueueAiSuggestionFilter,
            })}
          >
            <MenuItem value={ALL}>{allLabel}</MenuItem>
            {AI_SUGGESTION_OPTIONS.map((option) => (
              <MenuItem key={option} value={option}>{t(`${prefix}.aiSuggestion.filter.${option}`)}</MenuItem>
            ))}
          </TextField>
        ) : null}
        {sortControl}
      </Box>
      {showBulkActions ? (
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          useFlexGap
          sx={{ alignItems: { xs: 'stretch', sm: 'center' }, flexWrap: 'wrap' }}
        >
          <DisabledActionTooltip title={bulkDisabledReason}>
            <Button
              size="small"
              variant="contained"
              startIcon={<CheckOutlinedIcon />}
              disabled={bulkDisabledReason !== ''}
              onClick={onBulkApprove}
              sx={{ width: { xs: '100%', sm: 'auto' } }}
            >
              {t(`${prefix}.bulk.approve`, { count: selectedCount })}
            </Button>
          </DisabledActionTooltip>
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
            {t(`${prefix}.bulk.hint`)}
          </Typography>
        </Stack>
      ) : null}
    </Stack>
  );
}
