import { useContext, useId, useState, type RefObject } from 'react';
import {
  Box,
  Button,
  ButtonBase,
  Chip,
  Collapse,
  FormHelperText,
  IconButton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import ExpandMoreOutlinedIcon from '@mui/icons-material/ExpandMoreOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import type { CultivationType } from '../api/types';
import { AuthContext } from '../auth/authContextShared';
import { groupLabel } from '../crop-library/changeProposalReview';
import { PublicNameForm } from '../crop-library/components/publicCropLibrary/PublicNameForm';
import {
  CONTRIBUTOR_SOURCE_KINDS,
  EMPTY_CONTRIBUTOR_SOURCE,
  SOURCE_TITLE_MAX_LENGTH,
  SOURCE_URL_MAX_LENGTH,
  contributorSourceKindAllowsLink,
  countActiveContributorSources,
  hasSelectedContributorSourceKind,
  isContributorSourceEmpty,
  type ContributedProvenanceGroup,
  type ContributorSourceDraft,
  type ContributorSourceKind,
  type ContributorSourcesState,
  type ContributorSourcesValidation,
} from '../crop-library/contributorSources';
import { useTranslation } from '../i18n';
import { useMeasurements } from '../hooks/useMeasurements';

export interface ContributorSourceSectionProps {
  value: ContributorSourcesState;
  onChange: (next: ContributorSourcesState) => void;
  groups: readonly ContributedProvenanceGroup[];
  /** The crop's cultivation types: a growth duration names its type only where both occur. */
  growthDurationTypes?: readonly CultivationType[];
  validation?: ContributorSourcesValidation;
  showErrors?: boolean;
  disabled?: boolean;
  containerRef?: RefObject<HTMLDivElement | null>;
  /** Optional controlled open state; omit for internal collapsed-by-default state (#3361). */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

/** Chips grow with their label so long translations and group names wrap instead of clipping. */
const WRAPPING_CHIP_SX = {
  height: 'auto',
  maxWidth: '100%',
  '& .MuiChip-label': { whiteSpace: 'normal', py: 0.5 },
} as const;

interface ChoiceChipProps {
  label: string;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}

function ChoiceChip({ label, selected, disabled, onClick }: ChoiceChipProps) {
  return (
    <Chip
      label={label}
      clickable
      color={selected ? 'primary' : 'default'}
      variant={selected ? 'filled' : 'outlined'}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      sx={WRAPPING_CHIP_SX}
    />
  );
}

interface SourceFieldsProps {
  idPrefix: string;
  question: string;
  /** Names the chip group for assistive technology only; the block's own heading already frames it. */
  hideQuestion?: boolean;
  draft: ContributorSourceDraft;
  onChange: (next: ContributorSourceDraft) => void;
  error?: string | null;
  disabled: boolean;
}

/** The question, the four kind chips and, once a kind is chosen, its description and link. */
function ContributorSourceFields({
  idPrefix, question, hideQuestion = false, draft, onChange, error, disabled,
}: SourceFieldsProps) {
  const { t } = useTranslation('crops');
  const questionId = `${idPrefix}-question`;
  const { kind } = draft;

  const selectKind = (next: ContributorSourceKind): void => {
    if (next === kind) {
      onChange({ ...EMPTY_CONTRIBUTOR_SOURCE });
      return;
    }
    onChange({ ...draft, kind: next, url: contributorSourceKindAllowsLink(next) ? draft.url : '' });
  };

  return (
    <Stack spacing={1.25}>
      {hideQuestion ? null : (
        <Typography id={questionId} variant="body2" sx={{ fontWeight: 500 }}>
          {question}
        </Typography>
      )}
      <Stack
        role="group"
        aria-labelledby={hideQuestion ? undefined : questionId}
        aria-label={hideQuestion ? question : undefined}
        direction="row"
        useFlexGap
        spacing={1}
        sx={{ flexWrap: 'wrap' }}
      >
        {CONTRIBUTOR_SOURCE_KINDS.map((option) => (
          <ChoiceChip
            key={option}
            label={t(`library.provenance.contributor.kinds.${option}`)}
            selected={kind === option}
            disabled={disabled}
            onClick={() => selectKind(option)}
          />
        ))}
      </Stack>
      {kind ? (
        <Stack spacing={1.25}>
          <TextField
            label={t('library.provenance.contributor.titleLabel')}
            placeholder={t(`library.provenance.contributor.titlePlaceholders.${kind}`)}
            value={draft.title}
            onChange={(event) => onChange({ ...draft, title: event.target.value })}
            size="small"
            fullWidth
            disabled={disabled}
            slotProps={{ htmlInput: { maxLength: SOURCE_TITLE_MAX_LENGTH } }}
          />
          {contributorSourceKindAllowsLink(kind) ? (
            <TextField
              label={t('library.provenance.contributor.urlLabel')}
              placeholder={t('library.provenance.contributor.urlPlaceholder')}
              value={draft.url}
              onChange={(event) => onChange({ ...draft, url: event.target.value })}
              size="small"
              fullWidth
              disabled={disabled}
              error={Boolean(error)}
              helperText={error ?? undefined}
              slotProps={{ htmlInput: { maxLength: SOURCE_URL_MAX_LENGTH } }}
            />
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );
}

interface PublicNamePromptProps {
  disabled: boolean;
}

/** One quiet line while sources would appear without a name; the editor opens inline. */
function PublicNamePrompt({ disabled }: PublicNamePromptProps) {
  const { t } = useTranslation('crops');
  const [editing, setEditing] = useState(false);
  return (
    <Box>
      <Stack direction="row" useFlexGap spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2" color="text.secondary">
          {t('library.provenance.contributor.anonymousLine')}
        </Typography>
        {editing ? null : (
          <Button type="button" size="small" disabled={disabled} onClick={() => setEditing(true)}>
            {t('library.page.discussion.anonymousNotice.setPublicName')}
          </Button>
        )}
      </Stack>
      {editing ? (
        <PublicNameForm
          t={t}
          onClose={() => setEditing(false)}
          placeholder={t('library.provenance.contributor.publicNamePlaceholder')}
          nestedInForm
        />
      ) : null}
    </Box>
  );
}

interface SpecificSourceBlockProps {
  idPrefix: string;
  draft: ContributorSourceDraft;
  groupKeys: readonly string[];
  groups: readonly ContributedProvenanceGroup[];
  growthDurationTypes?: readonly CultivationType[];
  error?: string | null;
  groupsError?: string | null;
  disabled: boolean;
  onDraftChange: (next: ContributorSourceDraft) => void;
  onGroupKeysChange: (next: string[]) => void;
  onRemove: () => void;
}

function SpecificSourceBlock({
  idPrefix,
  draft,
  groupKeys,
  groups,
  growthDurationTypes,
  error,
  groupsError,
  disabled,
  onDraftChange,
  onGroupKeysChange,
  onRemove,
}: SpecificSourceBlockProps) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  const appliesToId = `${idPrefix}-applies-to`;
  const appliesToErrorId = `${idPrefix}-applies-to-error`;
  const appliesToHintId = `${idPrefix}-applies-to-hint`;
  const selected = new Set(groupKeys);
  const toggleGroup = (key: string): void => {
    onGroupKeysChange(selected.has(key) ? groupKeys.filter((item) => item !== key) : [...groupKeys, key]);
  };
  const hasGroupsError = Boolean(groupsError);
  const showHint = groupKeys.length === 0;
  const groupDescribedBy = [
    hasGroupsError ? appliesToErrorId : null,
    showHint ? appliesToHintId : null,
  ].filter(Boolean).join(' ') || undefined;

  return (
    <Box
      data-testid="contributor-source-specific"
      sx={{ p: 1.5, border: '1px solid', borderColor: hasGroupsError ? 'error.main' : 'divider', borderRadius: 1 }}
    >
      <Stack spacing={1.5}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography variant="subtitle2">{t('library.provenance.contributor.specificTitle')}</Typography>
          <IconButton
            type="button"
            size="small"
            aria-label={t('library.provenance.contributor.removeSpecific')}
            onClick={onRemove}
            disabled={disabled}
          >
            <DeleteOutlineOutlinedIcon fontSize="small" />
          </IconButton>
        </Stack>
        <ContributorSourceFields
          idPrefix={`${idPrefix}-specific`}
          question={t('library.provenance.contributor.sourceQuestion')}
          hideQuestion
          draft={draft}
          onChange={onDraftChange}
          error={error}
          disabled={disabled}
        />
        <Stack spacing={1} data-invalid-scroll-target={hasGroupsError ? 'true' : undefined}>
          <Typography id={appliesToId} variant="body2" color={hasGroupsError ? 'error' : undefined} sx={{ fontWeight: 500 }}>
            {t('library.provenance.contributor.appliesTo')}
          </Typography>
          <Stack
            role="group"
            aria-labelledby={appliesToId}
            aria-invalid={hasGroupsError ? 'true' : undefined}
            aria-describedby={groupDescribedBy}
            direction="row"
            useFlexGap
            spacing={1}
            sx={{ flexWrap: 'wrap' }}
          >
            {groups.map((group) => (
              <ChoiceChip
                key={group.key}
                label={groupLabel(group.fields, t, measurements, growthDurationTypes)}
                selected={selected.has(group.key)}
                disabled={disabled}
                onClick={() => toggleGroup(group.key)}
              />
            ))}
          </Stack>
          {hasGroupsError ? (
            <FormHelperText id={appliesToErrorId} error sx={{ mx: 0 }}>
              {groupsError}
            </FormHelperText>
          ) : null}
          {showHint ? (
            <Typography id={appliesToHintId} variant="caption" color="text.secondary">
              {t('library.provenance.contributor.appliesToHint')}
            </Typography>
          ) : null}
        </Stack>
      </Stack>
    </Box>
  );
}

/**
 * Collapsible optional source for crop-library contributions (#2579, #2629).
 *
 * Collapsed by default so contributions never gain an extra step. One kind
 * chip (optionally with a description and link) is the source of every
 * contributed field group; one extra block can give selected groups their own.
 */
export function ContributorSourceSection({
  value,
  onChange,
  groups,
  growthDurationTypes,
  validation,
  showErrors = false,
  disabled = false,
  containerRef,
  expanded: controlledExpanded,
  onExpandedChange,
}: ContributorSourceSectionProps) {
  const { t } = useTranslation('crops');
  const auth = useContext(AuthContext);
  const contentId = useId();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(false);

  const expanded = controlledExpanded ?? uncontrolledExpanded;
  const hasValidationError = Boolean(showErrors && validation && !validation.valid);
  const isOpen = expanded || hasValidationError;
  const toggleExpanded = (): void => {
    const next = !isOpen;
    if (controlledExpanded === undefined) {
      setUncontrolledExpanded(next);
    }
    onExpandedChange?.(next);
  };
  const activeCount = countActiveContributorSources(value);
  const singleKind = activeCount === 1
    ? (isContributorSourceEmpty(value.defaultSource) ? value.specificSource?.kind : value.defaultSource.kind)
    : null;
  const summary = singleKind
    ? t(`library.provenance.contributor.kinds.${singleKind}`)
    : t('library.provenance.contributor.activeCount', { count: activeCount });
  const showPublicNamePrompt = Boolean(auth?.user && !auth.user.public_display_name?.trim())
    && hasSelectedContributorSourceKind(value);
  const { specificSource } = value;

  return (
    <Box
      ref={containerRef}
      data-testid="contributor-source-section"
      sx={{
        border: '1px solid',
        borderColor: hasValidationError ? 'error.main' : 'divider',
        borderRadius: 1,
        overflow: 'hidden',
      }}
    >
      <ButtonBase
        type="button"
        aria-expanded={isOpen}
        aria-controls={contentId}
        disabled={disabled}
        onClick={toggleExpanded}
        data-testid="contributor-source-toggle"
        sx={{
          width: '100%',
          px: 1.75,
          py: 1.25,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          textAlign: 'left',
          '&:hover': { bgcolor: 'action.hover' },
        }}
      >
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
          <MenuBookOutlinedIcon fontSize="small" color="action" aria-hidden="true" />
          <Typography variant="subtitle2" component="span">
            {t('library.provenance.contributor.toggleTitle')}
          </Typography>
          {activeCount > 0 ? (
            <Chip size="small" color="primary" variant="outlined" label={summary} sx={{ maxWidth: '100%' }} />
          ) : null}
        </Stack>
        <ExpandMoreOutlinedIcon
          fontSize="small"
          color="action"
          aria-hidden="true"
          sx={{
            flexShrink: 0,
            transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 150ms ease',
          }}
        />
      </ButtonBase>

      <Collapse in={isOpen} unmountOnExit>
        <Box id={contentId} sx={{ px: 1.75, pb: 1.75, pt: 0.5 }}>
          <Stack spacing={1.5}>
            <ContributorSourceFields
              idPrefix={`${contentId}-default`}
              question={t(specificSource
                ? 'library.provenance.contributor.sourceQuestionRest'
                : 'library.provenance.contributor.sourceQuestion')}
              draft={value.defaultSource}
              onChange={(next) => onChange({ ...value, defaultSource: next })}
              error={showErrors ? validation?.defaultError : null}
              disabled={disabled}
            />

            {specificSource ? (
              <SpecificSourceBlock
                idPrefix={contentId}
                draft={specificSource}
                groupKeys={value.specificGroupKeys}
                groups={groups}
                growthDurationTypes={growthDurationTypes}
                error={showErrors ? validation?.specificError : null}
                groupsError={showErrors && validation?.specificNeedsGroups
                  ? t('library.provenance.contributor.specificNeedsGroups')
                  : null}
                disabled={disabled}
                onDraftChange={(next) => onChange({ ...value, specificSource: next })}
                onGroupKeysChange={(next) => onChange({ ...value, specificGroupKeys: next })}
                onRemove={() => onChange({ ...value, specificSource: null, specificGroupKeys: [] })}
              />
            ) : groups.length > 1 ? (
              <Box>
                <Button
                  type="button"
                  size="small"
                  startIcon={<AddIcon fontSize="small" />}
                  disabled={disabled}
                  onClick={() => onChange({ ...value, specificSource: { ...EMPTY_CONTRIBUTOR_SOURCE } })}
                >
                  {t('library.provenance.contributor.addSpecific')}
                </Button>
              </Box>
            ) : null}

            {showPublicNamePrompt ? <PublicNamePrompt disabled={disabled} /> : null}
          </Stack>
        </Box>
      </Collapse>
    </Box>
  );
}

