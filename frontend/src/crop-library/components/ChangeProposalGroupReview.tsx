import { useId, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import type { TFunction } from 'i18next';
import type {
  PublicCropChangeProposalStatus,
  PublicCropProposalFieldState,
  PublicCropProposalGroupDecision,
  PublicCropProposalGroupDecisionValue,
  PublicCropProposalGroupReview,
  PublicCropProposalReview,
} from '../../api/types';
import {
  segmentedToggleButtonGroupSx,
  segmentedToggleButtonSx,
} from '../../components/buttons/segmentedControlStyles';
import { useTranslation } from '../../i18n';
import { formatHistoryChangeValue, getCropFieldLabel } from '../../pages/cropsHistoryUtils';
import {
  canAcceptGroup,
  canRejectGroup,
  countGroupDecisions,
  groupLabel,
  openGroups,
  proposedGroupFields,
  type GroupDecisionDraft,
  type GroupDecisionDrafts,
} from '../changeProposalReview';

/** The backend's bound for a note to the contributor (#2422). */
const GROUP_NOTE_MAX_LENGTH = 2000;

const VALUE_GRID_SX = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, auto) minmax(0, 1fr)',
  columnGap: 1.5,
  rowGap: 0.25,
  m: 0,
  '& dt': { color: 'text.secondary' },
  '& dd': { m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
} as const;

/** The decision keeps its size beside a long group name, which wraps instead. */
const DECISION_TOGGLE_SX = {
  flexShrink: 0,
  '& .MuiToggleButton-root': { px: { xs: 1, sm: 1.5 }, whiteSpace: { xs: 'normal', sm: 'nowrap' } },
} as const;

type Translate = TFunction<'crops'>;

function formatState(field: string, state: PublicCropProposalFieldState | undefined, t: Translate): string {
  if (!state) return t('history.emptyValue');
  if (state.inherited_from !== null) {
    return t('library.moderation.contributions.groups.inheritedValue', {
      value: formatHistoryChangeValue(state.effective, field, t),
    });
  }
  return formatHistoryChangeValue(state.value, field, t);
}

function ChangeChip({ change, t }: { change: string | undefined; t: Translate }) {
  if (!change || change === 'unchanged') return null;
  return <Chip size="small" variant="outlined" label={t(`library.moderation.contributions.groups.changes.${change}`)} />;
}

function GroupFieldValues({
  group,
  field,
  isNewEntry,
  showLabel,
  readOnly = false,
  t,
}: {
  group: PublicCropProposalGroupReview;
  field: string;
  isNewEntry: boolean;
  showLabel: boolean;
  readOnly?: boolean;
  t: Translate;
}) {
  const current = group.current[field];
  const base = group.base?.[field];
  const showBase = (readOnly || group.status === 'conflict') && base !== undefined;
  const fallback = isNewEntry && current?.inherited_from !== null ? current : undefined;
  return (
    <Box>
      {showLabel ? (
        <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>{getCropFieldLabel(field, t)}</Typography>
          <ChangeChip change={group.changes[field]} t={t} />
        </Stack>
      ) : null}
      <Box component="dl" sx={VALUE_GRID_SX}>
        {showBase ? (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.base')}</Typography>
            <Typography component="dd" variant="body2">{formatState(field, base, t)}</Typography>
          </>
        ) : null}
        <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.proposed')}</Typography>
        <Typography component="dd" variant="body2">{formatHistoryChangeValue(group.proposed[field], field, t)}</Typography>
        {isNewEntry ? null : (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.current')}</Typography>
            <Typography component="dd" variant="body2">{formatState(field, current, t)}</Typography>
          </>
        )}
        {fallback ? (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.withoutValue')}</Typography>
            <Typography component="dd" variant="body2">{formatState(field, fallback, t)}</Typography>
          </>
        ) : null}
      </Box>
    </Box>
  );
}

function resolveReadOnlyDecision(
  recordedDecision: PublicCropProposalGroupDecision | undefined,
  proposalStatus: PublicCropChangeProposalStatus | undefined,
): PublicCropProposalGroupDecisionValue | null {
  if (recordedDecision) return recordedDecision.decision;
  if (proposalStatus === 'approved') return 'accept';
  if (proposalStatus === 'rejected') return 'reject';
  return null;
}

function GroupDecisionCard({
  group,
  decision,
  recordedDecision,
  proposalStatus,
  readOnly = false,
  isNewEntry,
  disabled,
  onChange,
}: {
  group: PublicCropProposalGroupReview;
  decision?: GroupDecisionDraft;
  recordedDecision?: PublicCropProposalGroupDecision;
  proposalStatus?: PublicCropChangeProposalStatus;
  readOnly?: boolean;
  isNewEntry: boolean;
  disabled: boolean;
  onChange?: (decision: GroupDecisionDraft) => void;
}) {
  const { t } = useTranslation('crops');
  const headingId = useId();
  const fields = proposedGroupFields(group);
  const label = groupLabel(fields, t);
  const value = decision?.decision ?? 'accept';
  const singleField = fields.length === 1 ? fields[0] : null;
  const readOnlyDecision = readOnly ? resolveReadOnlyDecision(recordedDecision, proposalStatus) : null;
  const recordedNote = recordedDecision?.note?.trim() ?? '';
  const hint = readOnly
    ? null
    : !canAcceptGroup(group)
      ? t('library.moderation.contributions.groups.conflictHint')
      : !canRejectGroup(group)
        ? t(isNewEntry
          ? 'library.moderation.contributions.groups.identityHint'
          : 'library.moderation.contributions.groups.wholeHint')
        : null;
  return (
    <Paper
      component="section"
      aria-labelledby={headingId}
      variant="outlined"
      data-testid="proposal-group"
      sx={{ p: 1.5, borderRadius: 1, borderColor: !readOnly && group.status === 'conflict' ? 'warning.main' : undefined }}
    >
      <Stack spacing={1}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}
        >
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
            <Typography id={headingId} component="h3" variant="subtitle2">{label}</Typography>
            {singleField ? <ChangeChip change={group.changes[singleField]} t={t} /> : null}
            {(!readOnly || proposalStatus === 'pending') && (group.status === 'conflict' || group.status === 'unknown_base') ? (
              <Chip
                size="small"
                color={group.status === 'conflict' ? 'warning' : 'default'}
                label={t(`library.moderation.contributions.groups.status.${group.status}`)}
              />
            ) : null}
          </Stack>
          {readOnly ? (
            readOnlyDecision ? (
              <Chip
                size="small"
                color={readOnlyDecision === 'accept' ? 'success' : 'error'}
                label={t(
                  readOnlyDecision === 'accept'
                    ? 'library.contributions.fieldDecision.accepted'
                    : 'library.contributions.fieldDecision.rejected',
                )}
                data-testid={`proposal-group-decision-${group.key}`}
              />
            ) : null
          ) : (
            <Box sx={DECISION_TOGGLE_SX}>
              <ToggleButtonGroup
                value={value}
                exclusive
                size="small"
                color="primary"
                aria-label={t('library.moderation.contributions.groups.decisionLabel', { group: label })}
                sx={segmentedToggleButtonGroupSx}
                onChange={(_, next: PublicCropProposalGroupDecisionValue | null) => {
                  if (next !== null) onChange?.({ decision: next, note: decision?.note ?? '' });
                }}
              >
                <ToggleButton value="accept" disabled={disabled || !canAcceptGroup(group)} sx={segmentedToggleButtonSx}>
                  {t('library.moderation.contributions.groups.accept')}
                </ToggleButton>
                <ToggleButton value="reject" disabled={disabled || !canRejectGroup(group)} sx={segmentedToggleButtonSx}>
                  {t('library.moderation.contributions.groups.reject')}
                </ToggleButton>
              </ToggleButtonGroup>
            </Box>
          )}
        </Stack>
        {hint ? <Typography variant="caption" color="text.secondary">{hint}</Typography> : null}
        {fields.map((field) => (
          <GroupFieldValues
            key={field}
            group={group}
            field={field}
            isNewEntry={isNewEntry}
            showLabel={singleField === null}
            readOnly={readOnly}
            t={t}
          />
        ))}
        {readOnly && recordedNote ? (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
            data-testid={`proposal-group-note-${group.key}`}
          >
            {t('library.contributions.fieldDecision.note', { note: recordedNote })}
          </Typography>
        ) : null}
        {!readOnly && value === 'reject' ? (
          <TextField
            label={t('library.moderation.contributions.groups.note')}
            value={decision?.note ?? ''}
            onChange={(event) => onChange?.({ decision: 'reject', note: event.target.value })}
            size="small"
            multiline
            minRows={1}
            fullWidth
            disabled={disabled}
            slotProps={{ htmlInput: { maxLength: GROUP_NOTE_MAX_LENGTH } }}
          />
        ) : null}
      </Stack>
    </Paper>
  );
}

function NoOpGroups({ groups, t }: { groups: PublicCropProposalGroupReview[]; t: Translate }) {
  return (
    <Stack spacing={0.5} data-testid="proposal-no-op-groups">
      {groups.map((group) => (
        <Typography key={group.key} variant="body2" color="text.secondary">
          {t('library.moderation.contributions.groups.noOpGroup', {
            group: groupLabel(proposedGroupFields(group), t),
            status: t(`library.moderation.contributions.groups.status.${group.status}`),
          })}
        </Typography>
      ))}
    </Stack>
  );
}

function InheritedValues({ review, t }: { review: PublicCropProposalReview; t: Translate }) {
  return (
    <Box component="dl" sx={VALUE_GRID_SX} data-testid="proposal-inherited-values">
      {Object.entries(review.inherited).map(([field, state]) => (
        <Box key={field} sx={{ display: 'contents' }}>
          <Typography component="dt" variant="body2">{getCropFieldLabel(field, t)}</Typography>
          <Typography component="dd" variant="body2">
            {formatHistoryChangeValue(state.effective, field, t)}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

export interface ChangeProposalGroupReviewProps {
  review: PublicCropProposalReview;
  decisions?: GroupDecisionDrafts;
  disabled?: boolean;
  readOnly?: boolean;
  proposalStatus?: PublicCropChangeProposalStatus;
  onDecisionChange?: (group: string, decision: GroupDecisionDraft) => void;
}

/**
 * The field groups of one proposal with the moderator's decision on each
 * (#2415): base, proposed and current values side by side, no-op groups
 * and a new entry's inherited values folded away. In `readOnly` mode (#2502)
 * displays recorded per-group decisions and notes for contributors.
 */
export default function ChangeProposalGroupReview({
  review,
  decisions = {},
  disabled = false,
  readOnly = false,
  proposalStatus,
  onDecisionChange,
}: ChangeProposalGroupReviewProps) {
  const { t } = useTranslation('crops');
  const [showNoOps, setShowNoOps] = useState(false);
  const [showInherited, setShowInherited] = useState(false);
  const open = openGroups(review);
  const noOps = review.groups.filter((group) => !group.decidable);
  const counts = countGroupDecisions(review, decisions);
  const inheritedCount = Object.keys(review.inherited).length;
  const isNewEntry = review.kind === 'new_publish';
  const recordedByGroup = new Map(review.decisions.map((item) => [item.group, item]));
  return (
    <Stack spacing={1.5}>
      {review.inherits_from ? (
        <Typography variant="body2" color="text.secondary">
          {t('library.moderation.contributions.groups.inheritsFrom', { name: review.inherits_from.label })}
        </Typography>
      ) : null}
      {!readOnly && open.length > 0 ? (
        <Stack
          direction="row"
          useFlexGap
          spacing={0.5}
          sx={{ flexWrap: 'wrap' }}
          aria-live="polite"
          data-testid="proposal-group-summary"
        >
          <Chip size="small" label={t('library.moderation.contributions.groups.summary.accepted', { number: counts.accepted })} />
          <Chip size="small" label={t('library.moderation.contributions.groups.summary.rejected', { number: counts.rejected })} />
          {counts.conflicts > 0 ? (
            <Chip
              size="small"
              color="warning"
              label={t('library.moderation.contributions.groups.summary.conflicts', { number: counts.conflicts })}
            />
          ) : null}
        </Stack>
      ) : null}
      {open.map((group) => (
        <GroupDecisionCard
          key={group.key}
          group={group}
          decision={decisions[group.key]}
          recordedDecision={recordedByGroup.get(group.key)}
          proposalStatus={proposalStatus}
          readOnly={readOnly}
          isNewEntry={isNewEntry}
          disabled={disabled}
          onChange={onDecisionChange ? (decision) => onDecisionChange(group.key, decision) : undefined}
        />
      ))}
      {noOps.length > 0 ? (
        <Box>
          <Button size="small" onClick={() => setShowNoOps((value) => !value)} aria-expanded={showNoOps}>
            {showNoOps
              ? t('library.moderation.contributions.groups.hideNoOps')
              : t('library.moderation.contributions.groups.showNoOps', { number: noOps.length })}
          </Button>
          {showNoOps ? <NoOpGroups groups={noOps} t={t} /> : null}
        </Box>
      ) : null}
      {inheritedCount > 0 ? (
        <Box>
          <Button size="small" onClick={() => setShowInherited((value) => !value)} aria-expanded={showInherited}>
            {showInherited
              ? t('library.moderation.contributions.groups.hideInherited')
              : t('library.moderation.contributions.groups.showInherited', { number: inheritedCount })}
          </Button>
          {showInherited ? <InheritedValues review={review} t={t} /> : null}
        </Box>
      ) : null}
    </Stack>
  );
}
