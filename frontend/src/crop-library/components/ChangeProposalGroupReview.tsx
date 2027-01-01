import { useId, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  FormControl,
  FormControlLabel,
  InputLabel,
  Link,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import type { TFunction } from 'i18next';
import type {
  CultivationType,
  PublicCropChangeProposalStatus,
  PublicCropEarlierDeclinedDecision,
  PublicCropFieldProvenanceStatus,
  PublicCropNotesOriginalReference,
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
import { ExpandableLinkifiedText } from '../../components/text/ExpandableLinkifiedText';
import { MarkedPlainText } from '../../components/text/MarkedPlainText';
import { textChangeMarkSx, type TextChangeKind } from '../../components/text/textChangeMarks';
import { compareTexts, type TextRange } from '../../utils/textComparison';
import { useTranslation } from '../../i18n';
import { getLanguageDisplayName } from '../../i18n/languages';
import { formatHistoryChangeValue, getCropFieldLabel } from '../../pages/cropsHistoryUtils';
import {
  canAcceptGroup,
  canRejectGroup,
  collectEarlierGeneralNotes,
  countGroupDecisions,
  groupLabel,
  isResolvableConflict,
  openGroups,
  proposedGroupFields,
  type GroupDecisionDraft,
  type GroupDecisionDrafts,
} from '../changeProposalReview';
import {
  hasVisibleProvenance,
  type GroupProvenanceDraft,
  type GroupProvenanceDrafts,
} from '../provenanceGroups';
import { FieldProvenanceIndicator } from './FieldProvenanceIndicator';
import { ModeratorGeneralNotesBox } from './ModeratorGeneralNotesBox';
import { MODERATION_PAGE_PATH } from '../moderationTabs';
import { useMeasurements } from '../../hooks/useMeasurements';
import type { Measurements } from '../../utils/measurements';
import { formatCalendarDate } from '../../utils/dateFormat';

/** The backend's bound for a note to the contributor (#2422). */
const GROUP_NOTE_MAX_LENGTH = 2000;
/** Matches the sync panel's collapsed line limit for long note text (#3392). */
const NOTES_REFERENCE_MAX_LINES = 4;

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

function initialProvenanceDraft(group: PublicCropProposalGroupReview): GroupProvenanceDraft {
  const proposedSource = group.proposed_provenance?.sources?.[0];
  return {
    enabled: true,
    status: 'reviewed',
    protected: Boolean(group.protected),
    sourceTitle: proposedSource?.title ?? '',
    sourceUrl: proposedSource?.url ?? '',
    scope: group.proposed_provenance?.scope ?? '',
  };
}

type FieldStates = Readonly<Record<string, PublicCropProposalFieldState | undefined>>;

/** The effective values of a set of field states; they name the unit of a value next to them. */
const effectiveValues = (states: FieldStates | null | undefined): Record<string, unknown> => (
  Object.fromEntries(Object.entries(states ?? {}).map(([field, state]) => [field, state?.effective]))
);

function formatState(
  field: string,
  states: FieldStates | null | undefined,
  t: Translate,
  measurements: Measurements,
): string {
  const state = states?.[field];
  if (!state) return t('history.emptyValue');
  if (state.inherited_from !== null) {
    return t('library.moderation.contributions.groups.inheritedValue', {
      value: formatHistoryChangeValue(state.effective, field, t, measurements, effectiveValues(states)),
    });
  }
  return formatHistoryChangeValue(state.value, field, t, measurements, effectiveValues(states));
}

function ChangeChip({ change, t }: { change: string | undefined; t: Translate }) {
  if (!change || change === 'unchanged') return null;
  return <Chip size="small" variant="outlined" label={t(`library.moderation.contributions.groups.changes.${change}`)} />;
}

function EarlierDeclinedNotice({
  field,
  decision,
  t,
}: {
  field: string;
  decision: PublicCropEarlierDeclinedDecision;
  t: Translate;
}) {
  const date = formatCalendarDate(decision.reviewed_at);
  const note = decision.note.trim();
  return (
    <Stack
      spacing={0.5}
      data-testid={`proposal-field-earlier-declined-${field}`}
      sx={{
        mt: 0.75,
        px: 1.25,
        py: 0.75,
        borderRadius: 1,
        borderLeft: 3,
        borderColor: 'warning.main',
        bgcolor: 'action.hover',
        minWidth: 0,
      }}
    >
      <Typography
        variant="caption"
        color="text.primary"
        sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}
      >
        {date
          ? t('library.moderation.contributions.groups.earlierDeclined.labelWithDate', { date })
          : t('library.moderation.contributions.groups.earlierDeclined.label')}
      </Typography>
      {note ? (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
        >
          {note}
        </Typography>
      ) : null}
      <Box>
        <Link
          href={`${MODERATION_PAGE_PATH}?contributionId=${decision.proposal_id}`}
          target="_blank"
          rel="noopener"
          variant="body2"
          sx={{ overflowWrap: 'anywhere' }}
        >
          {t('library.moderation.contributions.groups.earlierDeclined.openContribution')}
        </Link>
      </Box>
    </Stack>
  );
}

function OriginalNotesReference({
  reference,
  uiLanguage,
  t,
}: {
  reference: PublicCropNotesOriginalReference;
  uiLanguage: string;
  t: Translate;
}) {
  const languageName = getLanguageDisplayName(reference.language_code, uiLanguage);
  return (
    <Stack
      spacing={0.5}
      data-testid="proposal-group-notes-original-reference"
      sx={{
        px: 1.25,
        py: 0.75,
        borderRadius: 1,
        borderLeft: 3,
        borderColor: 'divider',
        bgcolor: 'action.hover',
        minWidth: 0,
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}
      >
        {t('library.moderation.contributions.groups.notesOriginalReference', { language: languageName })}
      </Typography>
      <ExpandableLinkifiedText
        text={reference.text}
        maxLines={NOTES_REFERENCE_MAX_LINES}
        variant="body2"
        color="text.primary"
        showMoreLabel={t('library.sync.showFullValue')}
        showLessLabel={t('library.sync.showLessValue')}
      />
    </Stack>
  );
}

/**
 * The changed words between the current and the proposed note. A new note, a
 * new language version and an inherited current value are not compared.
 */
function useNotesChanges(group: PublicCropProposalGroupReview, field: string, compare: boolean) {
  const proposed = group.proposed[field];
  const current = group.current[field];
  const before = compare && field === 'notes' && current?.inherited_from === null && typeof current.value === 'string'
    ? current.value : '';
  const after = typeof proposed === 'string' ? proposed : '';
  return useMemo(() => (before && before !== after ? compareTexts(before, after) : null), [before, after]);
}

function MarkedValue({ text, fallback, ranges, kind, t }: {
  text: unknown;
  fallback: string;
  ranges: readonly TextRange[] | undefined;
  kind: TextChangeKind;
  t: Translate;
}) {
  if (!ranges?.length || typeof text !== 'string') return fallback;
  return (
    <MarkedPlainText
      text={text}
      ranges={ranges}
      kind={kind}
      labels={{ start: t(`textChanges.${kind}Start`), end: t(`textChanges.${kind}End`) }}
    />
  );
}

/** Added words read as positive, removed ones as negative, like the decisions. */
const NOTES_CHANGE_SX = textChangeMarkSx(
  (theme) => theme.palette.success.main,
  (theme) => theme.palette.error.main,
);

function GroupFieldValues({
  group,
  field,
  isNewEntry,
  showLabel,
  readOnly = false,
  compareNotes,
  earlierDeclined,
  t,
}: {
  group: PublicCropProposalGroupReview;
  field: string;
  isNewEntry: boolean;
  showLabel: boolean;
  readOnly?: boolean;
  /** Mark the changed words of a note; off once a decision is history. */
  compareNotes: boolean;
  earlierDeclined?: PublicCropEarlierDeclinedDecision;
  t: Translate;
}) {
  const measurements = useMeasurements();
  const current = group.current[field];
  const base = group.base?.[field];
  const showBase = (readOnly || group.status === 'conflict') && base !== undefined;
  const fallback = isNewEntry && current?.inherited_from !== null ? current : undefined;
  const notesChanges = useNotesChanges(group, field, compareNotes && !isNewEntry);
  return (
    <Box sx={{ minWidth: 0 }}>
      {showLabel ? (
        <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>{getCropFieldLabel(field, t, measurements)}</Typography>
          <ChangeChip change={group.changes[field]} t={t} />
        </Stack>
      ) : null}
      <Box component="dl" sx={{ ...VALUE_GRID_SX, ...NOTES_CHANGE_SX }}>
        {showBase ? (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.base')}</Typography>
            <Typography component="dd" variant="body2">{formatState(field, group.base, t, measurements)}</Typography>
          </>
        ) : null}
        <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.proposed')}</Typography>
        <Typography component="dd" variant="body2">
          <MarkedValue
            text={group.proposed[field]}
            fallback={formatHistoryChangeValue(group.proposed[field], field, t, measurements, {
              ...effectiveValues(group.current), ...group.proposed,
            })}
            ranges={notesChanges?.added}
            kind="added"
            t={t}
          />
        </Typography>
        {isNewEntry ? null : (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.current')}</Typography>
            <Typography component="dd" variant="body2">
              <MarkedValue
                text={current?.value}
                fallback={formatState(field, group.current, t, measurements)}
                ranges={notesChanges?.removed}
                kind="removed"
                t={t}
              />
            </Typography>
          </>
        )}
        {fallback ? (
          <>
            <Typography component="dt" variant="body2">{t('library.moderation.contributions.groups.withoutValue')}</Typography>
            <Typography component="dd" variant="body2">{formatState(field, group.current, t, measurements)}</Typography>
          </>
        ) : null}
      </Box>
      {notesChanges?.status === 'same-words' || notesChanges?.status === 'too-large' ? (
        <Typography variant="caption" color="text.secondary" data-testid="proposal-notes-difference">
          {t(notesChanges.status === 'same-words' ? 'textChanges.sameWords' : 'textChanges.tooLarge')}
        </Typography>
      ) : null}
      {!readOnly && earlierDeclined ? (
        <EarlierDeclinedNotice field={field} decision={earlierDeclined} t={t} />
      ) : null}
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
  provenanceDraft,
  recordedDecision,
  earlierDeclinedByField,
  proposalStatus,
  readOnly = false,
  isNewEntry,
  growthDurationTypes,
  disabled,
  onChange,
  onProvenanceChange,
}: {
  group: PublicCropProposalGroupReview;
  decision?: GroupDecisionDraft;
  provenanceDraft?: GroupProvenanceDraft;
  recordedDecision?: PublicCropProposalGroupDecision;
  earlierDeclinedByField?: Readonly<Record<string, PublicCropEarlierDeclinedDecision>>;
  proposalStatus?: PublicCropChangeProposalStatus;
  readOnly?: boolean;
  isNewEntry: boolean;
  growthDurationTypes?: readonly CultivationType[];
  disabled: boolean;
  onChange?: (decision: GroupDecisionDraft) => void;
  onProvenanceChange?: (draft: GroupProvenanceDraft | null) => void;
}) {
  const { t, i18n } = useTranslation('crops');
  const measurements = useMeasurements();
  const headingId = useId();
  const fields = proposedGroupFields(group);
  const label = groupLabel(fields, t, measurements, growthDurationTypes);
  const value = decision?.decision ?? 'accept';
  const singleField = fields.length === 1 ? fields[0] : null;
  const readOnlyDecision = readOnly ? resolveReadOnlyDecision(recordedDecision, proposalStatus) : null;
  const recordedNote = recordedDecision?.note?.trim() ?? '';
  const showCurrentProvenance = hasVisibleProvenance(group.current_provenance);
  const showProposedProvenance = hasVisibleProvenance(group.proposed_provenance);
  const canCurateProvenance = !readOnly && value === 'accept' && canAcceptGroup(group) && Boolean(onProvenanceChange);
  const resolvable = !readOnly && isResolvableConflict(group);
  // A resolvable conflict asks which value applies, the current one first (#2936).
  const choices: { value: PublicCropProposalGroupDecisionValue; label: string; allowed: boolean }[] = resolvable
    ? [
      { value: 'reject', label: t('library.moderation.contributions.groups.keepCurrent'), allowed: canRejectGroup(group) },
      { value: 'accept', label: t('library.moderation.contributions.groups.takeProposed'), allowed: true },
    ]
    : [
      { value: 'accept', label: t('library.moderation.contributions.groups.accept'), allowed: canAcceptGroup(group) },
      { value: 'reject', label: t('library.moderation.contributions.groups.reject'), allowed: canRejectGroup(group) },
    ];
  const hint = readOnly
    ? null
    : resolvable
      ? t('library.moderation.contributions.groups.conflictHint')
      : !canAcceptGroup(group)
        ? t('library.moderation.contributions.groups.conflictRejectOnlyHint')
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
      sx={{
        p: 1.5,
        borderRadius: 1,
        borderColor: !readOnly && group.status === 'conflict'
          ? 'warning.main'
          : group.protected
            ? 'primary.main'
            : undefined,
      }}
    >
      <Stack spacing={1}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}
        >
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
            <Typography id={headingId} component="h3" variant="subtitle2">{label}</Typography>
            {group.notes_language_code ? (
              <Chip
                size="small"
                variant="outlined"
                label={getLanguageDisplayName(group.notes_language_code, i18n.resolvedLanguage ?? i18n.language)}
                data-testid={`proposal-group-notes-language-${group.key}`}
              />
            ) : null}
            {group.protected ? (
              <Chip
                size="small"
                color="primary"
                variant="outlined"
                icon={<LockOutlinedIcon />}
                label={t(
                  group.protected_inherited
                    ? 'library.provenance.protectedInherited'
                    : 'library.provenance.protected',
                )}
                data-testid={`proposal-group-protected-${group.key}`}
              />
            ) : null}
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
                {choices.map((choice) => (
                  <ToggleButton
                    key={choice.value}
                    value={choice.value}
                    disabled={disabled || !choice.allowed}
                    sx={segmentedToggleButtonSx}
                  >
                    {choice.label}
                  </ToggleButton>
                ))}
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
            compareNotes={!readOnly || proposalStatus === 'pending'}
            earlierDeclined={earlierDeclinedByField?.[field]}
            t={t}
          />
        ))}
        {group.notes_original_reference?.language_code && group.notes_original_reference.text.trim() ? (
          <OriginalNotesReference
            reference={group.notes_original_reference}
            uiLanguage={i18n.resolvedLanguage ?? i18n.language}
            t={t}
          />
        ) : null}
        {showCurrentProvenance || showProposedProvenance ? (
          <Stack
            spacing={0.75}
            sx={{ pt: 0.75, borderTop: '1px dashed', borderColor: 'divider' }}
            data-testid={`proposal-group-provenance-${group.key}`}
          >
            {showCurrentProvenance ? (
              <Box>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontWeight: 600 }}>
                  {t('library.provenance.moderation.currentSource')}
                </Typography>
                <FieldProvenanceIndicator provenance={group.current_provenance} />
              </Box>
            ) : null}
            {showProposedProvenance ? (
              <Box>
                <FieldProvenanceIndicator provenance={group.proposed_provenance} variant="proposed" />
              </Box>
            ) : null}
          </Stack>
        ) : null}
        {!readOnly && group.protected && (value === 'accept' || resolvable) ? (
          <Typography variant="caption" color="text.secondary">
            {t('library.provenance.moderation.protectedChangeHint')}
          </Typography>
        ) : null}
        {canCurateProvenance ? (
          <Box>
            {!provenanceDraft?.enabled ? (
              <Button
                size="small"
                variant="text"
                disabled={disabled}
                onClick={() => onProvenanceChange?.(initialProvenanceDraft(group))}
              >
                {t('library.provenance.moderation.curateAction')}
              </Button>
            ) : (
              <Stack
                spacing={1}
                sx={{ p: 1.25, borderRadius: 1, bgcolor: 'action.hover' }}
                data-testid={`proposal-group-curation-${group.key}`}
              >
                <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                    {t('library.provenance.moderation.curationHeading')}
                  </Typography>
                  <Button
                    size="small"
                    color="inherit"
                    disabled={disabled}
                    onClick={() => onProvenanceChange?.(null)}
                  >
                    {t('library.provenance.moderation.cancelCuration')}
                  </Button>
                </Stack>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
                  <FormControl size="small" sx={{ minWidth: 160 }}>
                    <InputLabel id={`proposal-prov-status-${group.key}`}>
                      {t('library.provenance.dialog.statusLabel')}
                    </InputLabel>
                    <Select
                      labelId={`proposal-prov-status-${group.key}`}
                      value={provenanceDraft.status}
                      label={t('library.provenance.dialog.statusLabel')}
                      disabled={disabled}
                      onChange={(event) => {
                        const nextStatus = event.target.value as PublicCropFieldProvenanceStatus;
                        onProvenanceChange?.({
                          ...provenanceDraft,
                          status: nextStatus,
                          protected: nextStatus === 'community' ? false : provenanceDraft.protected,
                        });
                      }}
                    >
                      <MenuItem value="community">{t('library.provenance.status.community')}</MenuItem>
                      <MenuItem value="reviewed">{t('library.provenance.status.reviewed')}</MenuItem>
                      <MenuItem value="curated">{t('library.provenance.status.curated')}</MenuItem>
                    </Select>
                  </FormControl>
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={provenanceDraft.status !== 'community' && provenanceDraft.protected}
                        disabled={disabled || provenanceDraft.status === 'community'}
                        onChange={(event) => onProvenanceChange?.({
                          ...provenanceDraft,
                          protected: event.target.checked,
                        })}
                      />
                    }
                    label={<Typography variant="body2">{t('library.provenance.dialog.protectedLabel')}</Typography>}
                  />
                </Stack>
                <TextField
                  label={t('library.provenance.dialog.sourceTitle')}
                  value={provenanceDraft.sourceTitle}
                  onChange={(event) => onProvenanceChange?.({ ...provenanceDraft, sourceTitle: event.target.value })}
                  size="small"
                  fullWidth
                  disabled={disabled}
                  slotProps={{ htmlInput: { maxLength: 200 } }}
                />
                <TextField
                  label={t('library.provenance.dialog.sourceUrl')}
                  value={provenanceDraft.sourceUrl}
                  onChange={(event) => onProvenanceChange?.({ ...provenanceDraft, sourceUrl: event.target.value })}
                  size="small"
                  fullWidth
                  disabled={disabled}
                  slotProps={{ htmlInput: { maxLength: 500 } }}
                />
                <TextField
                  label={t('library.provenance.dialog.scopeLabel')}
                  value={provenanceDraft.scope}
                  onChange={(event) => onProvenanceChange?.({ ...provenanceDraft, scope: event.target.value })}
                  size="small"
                  fullWidth
                  disabled={disabled}
                  slotProps={{ htmlInput: { maxLength: 300 } }}
                />
              </Stack>
            )}
          </Box>
        ) : null}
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

function NoOpGroups({ groups, growthDurationTypes, t }: {
  groups: PublicCropProposalGroupReview[]; growthDurationTypes?: readonly CultivationType[]; t: Translate;
}) {
  const measurements = useMeasurements();
  return (
    <Stack spacing={0.5} data-testid="proposal-no-op-groups">
      {groups.map((group) => (
        <Typography key={group.key} variant="body2" color="text.secondary">
          {t('library.moderation.contributions.groups.noOpGroup', {
            group: groupLabel(proposedGroupFields(group), t, measurements, growthDurationTypes),
            status: t(`library.moderation.contributions.groups.status.${group.status}`),
          })}
        </Typography>
      ))}
    </Stack>
  );
}

function InheritedValues({ review, t }: { review: PublicCropProposalReview; t: Translate }) {
  const measurements = useMeasurements();
  return (
    <Box component="dl" sx={VALUE_GRID_SX} data-testid="proposal-inherited-values">
      {Object.entries(review.inherited).map(([field, state]) => (
        <Box key={field} sx={{ display: 'contents' }}>
          <Typography component="dt" variant="body2">{getCropFieldLabel(field, t, measurements, review.growth_duration_types)}</Typography>
          <Typography component="dd" variant="body2">
            {formatHistoryChangeValue(state.effective, field, t, measurements, effectiveValues(review.inherited))}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

export interface ChangeProposalGroupReviewProps {
  review: PublicCropProposalReview;
  decisions?: GroupDecisionDrafts;
  provenanceDrafts?: GroupProvenanceDrafts;
  disabled?: boolean;
  readOnly?: boolean;
  proposalStatus?: PublicCropChangeProposalStatus;
  onDecisionChange?: (group: string, decision: GroupDecisionDraft) => void;
  onProvenanceChange?: (group: string, draft: GroupProvenanceDraft | null) => void;
}

/**
 * The field groups of one proposal with the moderator's decision on each
 * (#2415, #2418): base, proposed and current values side by side, plus
 * protection and source context, with no-op groups and a new entry's inherited
 * values folded away. In `readOnly` mode (#2502) displays recorded per-group
 * decisions and notes for contributors.
 */
export default function ChangeProposalGroupReview({
  review,
  decisions = {},
  provenanceDrafts = {},
  disabled = false,
  readOnly = false,
  proposalStatus,
  onDecisionChange,
  onProvenanceChange,
}: ChangeProposalGroupReviewProps) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  const [showNoOps, setShowNoOps] = useState(false);
  const [showInherited, setShowInherited] = useState(false);
  const open = openGroups(review);
  const noOps = review.groups.filter((group) => !group.decidable);
  const counts = countGroupDecisions(review, decisions);
  const inheritedCount = Object.keys(review.inherited).length;
  const isNewEntry = review.kind === 'new_publish';
  const recordedByGroup = new Map(review.decisions.map((item) => [item.group, item]));
  const openFields = open.flatMap(proposedGroupFields);
  const { notes: earlierGeneralNotes, markedCount: earlierDeclinedCount } = readOnly
    ? { notes: [], markedCount: 0 }
    : collectEarlierGeneralNotes(openFields, review.earlier_declined_values);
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
      {!readOnly ? (
        <ModeratorGeneralNotesBox
          notes={earlierGeneralNotes}
          markedCount={earlierDeclinedCount}
          heading={t('library.moderation.contributions.groups.earlierDeclined.generalNoteLabel')}
          formatFieldLabel={(field) => getCropFieldLabel(field, t, measurements, review.growth_duration_types)}
          containerTestId="proposal-earlier-general-notes"
          entryTestIdPrefix="proposal-earlier-general-note"
        />
      ) : null}
      {open.map((group) => (
        <GroupDecisionCard
          key={group.key}
          group={group}
          decision={decisions[group.key]}
          provenanceDraft={provenanceDrafts[group.key]}
          recordedDecision={recordedByGroup.get(group.key)}
          earlierDeclinedByField={review.earlier_declined_values}
          proposalStatus={proposalStatus}
          readOnly={readOnly}
          isNewEntry={isNewEntry}
          growthDurationTypes={review.growth_duration_types}
          disabled={disabled}
          onChange={onDecisionChange ? (decision) => onDecisionChange(group.key, decision) : undefined}
          onProvenanceChange={onProvenanceChange ? (draft) => onProvenanceChange(group.key, draft) : undefined}
        />
      ))}
      {noOps.length > 0 ? (
        <Box>
          <Button size="small" onClick={() => setShowNoOps((value) => !value)} aria-expanded={showNoOps}>
            {showNoOps
              ? t('library.moderation.contributions.groups.hideNoOps')
              : t('library.moderation.contributions.groups.showNoOps', { number: noOps.length })}
          </Button>
          {showNoOps ? <NoOpGroups groups={noOps} growthDurationTypes={review.growth_duration_types} t={t} /> : null}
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
