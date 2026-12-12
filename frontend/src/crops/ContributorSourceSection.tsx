import { useContext, useId, useState } from 'react';
import {
  Alert,
  Box,
  ButtonBase,
  Chip,
  Collapse,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import ExpandMoreOutlinedIcon from '@mui/icons-material/ExpandMoreOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import type { PublicCropProvenanceSourceKind } from '../api/types';
import { AuthContext } from '../auth/authContextShared';
import { groupLabel } from '../crop-library/changeProposalReview';
import { AnonymousPostingNotice } from '../crop-library/components/publicCropLibrary/AnonymousPostingNotice';
import {
  CONTRIBUTOR_SOURCE_KINDS,
  EMPTY_CONTRIBUTOR_SOURCE,
  SOURCE_NOTE_MAX_LENGTH,
  SOURCE_SCOPE_MAX_LENGTH,
  SOURCE_TITLE_MAX_LENGTH,
  SOURCE_URL_MAX_LENGTH,
  countActiveContributorSources,
  type ContributedProvenanceGroup,
  type ContributorSourceDraft,
  type ContributorSourcesState,
  type ContributorSourcesValidation,
} from '../crop-library/contributorSources';
import { useTranslation } from '../i18n';

export interface ContributorSourceSectionProps {
  value: ContributorSourcesState;
  onChange: (next: ContributorSourcesState) => void;
  groups: readonly ContributedProvenanceGroup[];
  validation?: ContributorSourcesValidation;
  showErrors?: boolean;
  disabled?: boolean;
}

interface SourceFieldsProps {
  idPrefix: string;
  draft: ContributorSourceDraft;
  onChange: (patch: Partial<ContributorSourceDraft>) => void;
  error?: string | null;
  disabled?: boolean;
}

function ContributorSourceFields({
  idPrefix,
  draft,
  onChange,
  error,
  disabled = false,
}: SourceFieldsProps) {
  const { t } = useTranslation('crops');
  const kindLabelId = `${idPrefix}-kind`;
  return (
    <Stack spacing={1.25}>
      {error ? <Alert severity="error">{error}</Alert> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25}>
        <FormControl size="small" sx={{ minWidth: { xs: '100%', sm: 185 } }}>
          <InputLabel id={kindLabelId}>{t('library.provenance.dialog.sourceKind')}</InputLabel>
          <Select
            labelId={kindLabelId}
            value={draft.kind}
            label={t('library.provenance.dialog.sourceKind')}
            disabled={disabled}
            onChange={(event) => onChange({
              kind: event.target.value as PublicCropProvenanceSourceKind,
            })}
          >
            {CONTRIBUTOR_SOURCE_KINDS.map((kind) => (
              <MenuItem key={kind} value={kind}>
                {t(`library.provenance.sourceKinds.${kind}`)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <TextField
          label={t('library.provenance.dialog.sourceTitle')}
          placeholder={t('library.provenance.contributor.titlePlaceholder')}
          value={draft.title}
          onChange={(event) => onChange({ title: event.target.value })}
          size="small"
          fullWidth
          disabled={disabled}
          slotProps={{ htmlInput: { maxLength: SOURCE_TITLE_MAX_LENGTH } }}
        />
      </Stack>
      <TextField
        label={t('library.provenance.dialog.sourceUrl')}
        value={draft.url}
        onChange={(event) => onChange({ url: event.target.value })}
        size="small"
        fullWidth
        disabled={disabled}
        slotProps={{ htmlInput: { maxLength: SOURCE_URL_MAX_LENGTH } }}
      />
      <TextField
        label={t('library.provenance.dialog.sourceNote')}
        placeholder={t('library.provenance.contributor.notePlaceholder')}
        value={draft.note}
        onChange={(event) => onChange({ note: event.target.value })}
        size="small"
        fullWidth
        disabled={disabled}
        slotProps={{ htmlInput: { maxLength: SOURCE_NOTE_MAX_LENGTH } }}
      />
      <TextField
        label={t('library.provenance.dialog.scopeLabel')}
        placeholder={t('library.provenance.dialog.scopePlaceholder')}
        value={draft.scope}
        onChange={(event) => onChange({ scope: event.target.value })}
        size="small"
        fullWidth
        disabled={disabled}
        slotProps={{ htmlInput: { maxLength: SOURCE_SCOPE_MAX_LENGTH } }}
      />
    </Stack>
  );
}

/**
 * Collapsible optional source block for crop-library contributions (#2579).
 *
 * Collapsed by default so contributions never gain an extra step or dialog.
 * One optional source applies to every contributed field group, with optional
 * per-group overrides when more than one group is being shared.
 */
export function ContributorSourceSection({
  value,
  onChange,
  groups,
  validation,
  showErrors = false,
  disabled = false,
}: ContributorSourceSectionProps) {
  const { t } = useTranslation('crops');
  const auth = useContext(AuthContext);
  const contentId = useId();
  const overrideSelectId = useId();
  const [expanded, setExpanded] = useState(false);

  const hasValidationError = Boolean(showErrors && validation && !validation.valid);
  const isOpen = expanded || hasValidationError;
  const activeCount = countActiveContributorSources(value);
  const showAnonymousNotice = Boolean(auth?.user && !auth.user.public_display_name?.trim());

  const groupByKey = new Map(groups.map((group) => [group.key, group]));
  const activeOverrideEntries = Object.entries(value.groupOverrides)
    .filter(([key]) => groupByKey.has(key));
  const availableOverrideGroups = groups.filter(
    (group) => !Object.prototype.hasOwnProperty.call(value.groupOverrides, group.key),
  );

  const updateDefault = (patch: Partial<ContributorSourceDraft>): void => {
    onChange({
      ...value,
      defaultSource: { ...value.defaultSource, ...patch },
    });
  };

  const addOverride = (groupKey: string): void => {
    if (!groupKey || !groupByKey.has(groupKey)) return;
    onChange({
      ...value,
      groupOverrides: {
        ...value.groupOverrides,
        [groupKey]: { ...EMPTY_CONTRIBUTOR_SOURCE },
      },
    });
  };

  const updateOverride = (groupKey: string, patch: Partial<ContributorSourceDraft>): void => {
    const existing = value.groupOverrides[groupKey] ?? EMPTY_CONTRIBUTOR_SOURCE;
    onChange({
      ...value,
      groupOverrides: {
        ...value.groupOverrides,
        [groupKey]: { ...existing, ...patch },
      },
    });
  };

  const removeOverride = (groupKey: string): void => {
    const nextOverrides = { ...value.groupOverrides };
    delete nextOverrides[groupKey];
    onChange({
      ...value,
      groupOverrides: nextOverrides,
    });
  };

  return (
    <Box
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
        onClick={() => setExpanded((previous) => !previous)}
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
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              label={t('library.provenance.contributor.activeCount', { count: activeCount })}
            />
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
            <Typography variant="caption" color="text.secondary">
              {t('library.provenance.contributor.intro')}
            </Typography>

            {showAnonymousNotice ? (
              <AnonymousPostingNotice
                t={t}
                messageKey="library.provenance.contributor.anonymousNotice"
              />
            ) : null}

            <ContributorSourceFields
              idPrefix={`${contentId}-default`}
              draft={value.defaultSource}
              onChange={updateDefault}
              error={showErrors ? validation?.defaultError : null}
              disabled={disabled}
            />

            {groups.length > 1 ? (
              <>
                <Divider />
                <Stack spacing={1.25}>
                  <Typography variant="caption" color="text.secondary">
                    {t('library.provenance.contributor.overrideIntro')}
                  </Typography>

                  {activeOverrideEntries.map(([groupKey, draft]) => {
                    const group = groupByKey.get(groupKey);
                    if (!group) return null;
                    const label = groupLabel(group.fields, t);
                    return (
                      <Box
                        key={groupKey}
                        data-testid={`contributor-source-override-${groupKey}`}
                        sx={{
                          p: 1.25,
                          border: '1px solid',
                          borderColor: 'divider',
                          borderRadius: 1,
                          bgcolor: 'action.hover',
                        }}
                      >
                        <Stack spacing={1}>
                          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                            <Typography variant="caption" sx={{ fontWeight: 600 }}>
                              {label}
                            </Typography>
                            <IconButton
                              size="small"
                              aria-label={t('library.provenance.contributor.removeOverride', { group: label })}
                              onClick={() => removeOverride(groupKey)}
                              disabled={disabled}
                            >
                              <DeleteOutlineOutlinedIcon fontSize="small" />
                            </IconButton>
                          </Stack>
                          <ContributorSourceFields
                            idPrefix={`${contentId}-override-${groupKey}`}
                            draft={draft}
                            onChange={(patch) => updateOverride(groupKey, patch)}
                            error={showErrors ? validation?.groupErrors[groupKey] : null}
                            disabled={disabled}
                          />
                        </Stack>
                      </Box>
                    );
                  })}

                  {availableOverrideGroups.length > 0 ? (
                    <FormControl size="small" fullWidth>
                      <InputLabel id={overrideSelectId}>
                        {t('library.provenance.contributor.overrideSelectLabel')}
                      </InputLabel>
                      <Select
                        labelId={overrideSelectId}
                        value=""
                        label={t('library.provenance.contributor.overrideSelectLabel')}
                        disabled={disabled}
                        onChange={(event) => addOverride(String(event.target.value))}
                      >
                        {availableOverrideGroups.map((group) => (
                          <MenuItem key={group.key} value={group.key}>
                            {groupLabel(group.fields, t)}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  ) : null}
                </Stack>
              </>
            ) : null}
          </Stack>
        </Box>
      </Collapse>
    </Box>
  );
}
