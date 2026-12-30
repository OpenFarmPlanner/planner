import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Paper,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import type { SystemStyleObject } from '@mui/system';
import CheckOutlinedIcon from '@mui/icons-material/CheckOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import CloseOutlinedIcon from '@mui/icons-material/CloseOutlined';
import GavelOutlinedIcon from '@mui/icons-material/GavelOutlined';
import RestoreOutlinedIcon from '@mui/icons-material/RestoreOutlined';
import { cropSpeciesAPI, publicCropAPI, publicLibraryModeratorRequestAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type {
  CropSpecies,
  PublicCrop,
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreview,
  PublicCropBulkApprovalResult,
  PublicCropChangePackage,
  PublicCropChangeProposal,
  PublicCropModerationSuggestionEvaluation,
  PublicCropChangeProposalReviewedState,
  PublicCropProposalReview,
  PublicLibraryModeratorRequest,
  SharedScientificNameReview,
} from '../../api/types';
import { useAuth } from '../../auth/useAuth';
import PageContainer from '../../components/layout/PageContainer';
import { useSubmitFieldErrors } from '../../hooks/useSubmitFieldErrors';
import { useTranslation } from '../../i18n';
import { getLanguageDisplayName, normalizeLanguageTag, SUPPORTED_LANGUAGES } from '../../i18n/languages';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { AppTooltip } from '../../components/AppTooltip';
import { DELETE_UNDO_DURATION_MS, DeleteUndoSnackbar } from '../../components/data-grid/DeleteUndoSnackbar';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import ChangeProposalQueue, {
  type ChangeProposalQueueStatusView,
  type ChangeProposalReviewDetails,
} from '../components/ChangeProposalQueue';
import ContributionPolicyPanel from '../components/ContributionPolicyPanel';
import CropSpeciesChangesPanel from '../components/CropSpeciesChangesPanel';
import ContributorTrustDialog from '../components/ContributorTrustDialog';
import { publicCropRestoreErrorKey } from '../publicCropRestoreError';
import { useTrustDialogFocus } from '../trustDialogFocus';
import { useDecisionFocus } from '../useDecisionFocus';
import { plantHealthAPI } from '../plant-health/api';
import { ModerationTabBar, ModerationTabPanel, type ModerationTabDefinition } from '../components/ModerationTabs';
import { fetchContributionCounts } from '../moderationCounts';
import { MODERATION_TAB_PARAM, MODERATION_TABS, resolveModerationTab, type ModerationTab } from '../moderationTabs';
import ModeratorsCard from '../components/ModeratorsCard';
import ModerationTeamCard from '../components/ModerationTeamCard';
import LiveContributionsPanel from '../components/LiveContributionsPanel';
import { isContributorTrustEnabled } from '../contributorTrust';
import { getPublicCropTitle } from '../publicCropDisplay';
import { PlantHealthCataloguePanel } from '../plant-health/PlantHealthCataloguePanel';
import { EppoCodeLink } from '../components/EppoCodeLink';
import { SpeciesApprovalFields } from '../components/SpeciesApprovalFields';
import { CropSpeciesEditDialog } from '../components/CropSpeciesEditDialog';
import { SpeciesEppoFields } from '../components/SpeciesEppoFields';
import {
  SharedScientificNameInfo,
  SharedScientificNameWarning,
} from '../components/SharedScientificNameNotice';
import { getSharedScientificNameConflict } from '../sharedScientificName';
import { formatSpeciesChangePointer } from '../speciesChangePointer';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import SortableTableCell from '../components/SortableTableCell';
import {
  dateSortValue,
  isSameSort,
  sortRows,
  useStoredTableSort,
  type SortValue,
  type TableSort,
} from '../moderationSort';
import { SpeciesTranslationCell } from '../components/SpeciesTranslationPreview';
import { deriveEppoSourceUrl, isInvalidEppoCodeInput, normalizeEppoCode } from '../../crops/eppoCode';
import {
  buildSpeciesApprovalPayload,
  createEmptySpeciesApprovalTranslations,
  getInitialSpeciesApprovalTranslations,
  getSpeciesTranslation,
  REQUIRED_SPECIES_LANGUAGES,
  type RequiredSpeciesLanguage,
  type SpeciesApprovalTranslation,
  type SpeciesApprovalTranslations,
  mapRequiredSpeciesLanguages,
} from '../../crops/cropSpeciesMatching';
import { formatCalendarDate } from '../../utils/dateFormat';

const ALIAS_SEARCH_DEBOUNCE_MS = 250;
const SHARED_NAME_LOOKUP_DEBOUNCE_MS = 300;
// Browser-storage key of the "show all languages" toggle; keep the spelling stable.
const SPECIES_ALL_LANGUAGES_STORAGE_KEY = 'moderationSpeciesAllLanguages';
const ALIAS_SPECIES_PAGE_SIZE = 20;

const SPECIES_SORT_COLUMNS = ['name', 'proposer'] as const;
type SpeciesSortColumn = typeof SPECIES_SORT_COLUMNS[number];
const REMOVED_SORT_COLUMNS = ['name', 'reason', 'date'] as const;
type RemovedSortColumn = typeof REMOVED_SORT_COLUMNS[number];
const REQUEST_SORT_COLUMNS = ['user', 'date'] as const;
type RequestSortColumn = typeof REQUEST_SORT_COLUMNS[number];
const DEFAULT_SPECIES_SORT: TableSort<SpeciesSortColumn> = { column: 'name', direction: 'asc' };
const DEFAULT_REMOVED_SORT: TableSort<RemovedSortColumn> = { column: 'name', direction: 'asc' };
const DEFAULT_REQUEST_SORT: TableSort<RequestSortColumn> = { column: 'date', direction: 'desc' };

/** Pages of a list that changes while loading can overlap; each row is kept once. */
const uniqueById = <T extends { id: number }>(rows: T[]): T[] => (
  [...new Map(rows.map((row) => [row.id, row])).values()]
);

const removedCropName = (crop: PublicCrop): string => (
  [crop.display_name || crop.name, crop.variety].filter(Boolean).join(' · ')
);

const PROPOSAL_REVIEW_ERROR_MESSAGES: Record<string, string> = {
  proposal_base_conflict: 'library.moderation.contributions.baseConflict',
  proposal_review_stale: 'library.moderation.contributions.reviewStale',
  group_decisions_mismatch: 'library.moderation.contributions.reviewStale',
  group_result_invalid: 'library.moderation.contributions.groups.resultInvalid',
  variety_parent_changed: 'library.moderation.contributions.varietyParentChanged',
  linked_parent_entry_unavailable: 'library.moderation.contributions.varietyParentChanged',
  linked_parent_species_mismatch: 'library.moderation.contributions.varietyParentChanged',
  library_pin_requires_link: 'library.moderation.contributions.varietyParentFieldsInvalid',
  library_pin_field_not_allowed: 'library.moderation.contributions.varietyParentFieldsInvalid',
  library_pin_field_empty: 'library.moderation.contributions.varietyParentFieldsInvalid',
  library_unpin_field_not_pinned: 'library.moderation.contributions.varietyParentFieldsInvalid',
  library_pin_field_not_in_update: 'library.moderation.contributions.varietyParentFieldsInvalid',
  invalid_public_crop_sync_fields: 'library.moderation.contributions.varietyParentFieldsInvalid',
  public_crop_sync_field_empty: 'library.moderation.contributions.varietyParentFieldsInvalid',
  public_crop_sync_field_not_pushable: 'library.moderation.contributions.varietyParentFieldsInvalid',
  invalid_notes_language_code: 'library.moderation.contributions.varietyParentFieldsInvalid',
  invalid_contribution_values: 'library.moderation.contributions.varietyParentFieldsInvalid',
};

/** Codes after which the queue reloads, so the next review shows the current state. */
const PROPOSAL_REVIEW_RELOAD_CODES = new Set([
  'proposal_base_conflict', 'proposal_review_stale', 'group_decisions_mismatch',
  'variety_parent_changed', 'linked_parent_entry_unavailable', 'linked_parent_species_mismatch',
]);

/**
 * The entry version and proposal revision the moderator saw, which the
 * approval must still match: those of the field-group review shown in the
 * dialog, otherwise those of the queue row. Opening the review dialog of a
 * proposal without a recorded base, or of a variety whose parent crop changed,
 * shows that it is reviewed against the current state.
 */
const reviewedProposalState = (
  proposal: PublicCropChangeProposal,
  review: PublicCropProposalReview | null,
): PublicCropChangeProposalReviewedState => ({
  expected_version: review?.current_version ?? proposal.public_crop_version ?? 0,
  expected_proposal_updated_at: review?.proposal_updated_at ?? proposal.updated_at ?? '',
  ...(review?.proposal_revision ?? proposal.revision
    ? { expected_proposal_revision: review?.proposal_revision ?? proposal.revision }
    : {}),
  ...(proposal.base_status === 'unknown' || review?.status === 'parent_changed'
    ? { review_against_current: true } : {}),
});

// No `padding="checkbox"`: its MUI rule outranks `p: 0` here, and the 44px
// checkbox target then no longer fits the 44px column (#2934).
const speciesSelectionCellSx = {
  position: 'sticky', left: 0, zIndex: 2, bgcolor: 'background.paper',
  width: 44, minWidth: 44, maxWidth: 44, p: 0,
} as const;
const speciesIdentityCellSx = {
  position: 'sticky', left: 44, zIndex: 2, bgcolor: 'background.paper',
  width: { xs: 88, sm: 220 }, px: { xs: 0.5, sm: 2 }, overflowWrap: 'anywhere',
  borderRight: 1, borderColor: 'divider',
} as const;
const speciesActionsCellSx = {
  position: 'sticky', right: 0, zIndex: 2, bgcolor: 'background.paper',
  width: { xs: 44, lg: 260 }, px: { xs: 0, lg: 1 },
  borderLeft: 1, borderColor: 'divider',
} as const;
const speciesActionButtonSx = {
  minWidth: { xs: 44, lg: 0 }, minHeight: { xs: 44, lg: 0 }, px: { xs: 0, lg: 1 },
  '& .MuiButton-startIcon': { mr: { xs: 0, lg: 1 }, ml: 0 },
} as const;
const speciesLanguageCellSx = {
  width: { xs: 140, sm: 190 }, px: { xs: 1, sm: 2 },
  verticalAlign: 'top', overflowWrap: 'anywhere',
} as const;
// Below `sm` the synonym table scrolls sideways inside the inset page, so its
// edit action stays pinned to the right edge as an icon button, like the
// proposal table's actions.
const aliasActionsCellSx = (theme: Theme): SystemStyleObject<Theme> => ({
  [theme.breakpoints.down('sm')]: {
    position: 'sticky', right: 0, zIndex: 1, bgcolor: 'background.paper',
    width: 44, px: 1, borderLeft: 1, borderColor: 'divider',
  },
});
const aliasEditButtonSx = (theme: Theme): SystemStyleObject<Theme> => ({
  [theme.breakpoints.down('sm')]: {
    minWidth: 44, minHeight: 44, px: 0,
    '& .MuiButton-startIcon': { mx: 0 },
  },
});
const aliasActionLabelSx = { display: { xs: 'none', sm: 'inline' } } as const;

/** Whether a proposal already has every required common name, i.e. can be approved as stored. */
const isSpeciesProposalComplete = (species: CropSpecies): boolean => REQUIRED_SPECIES_LANGUAGES.every(
  (languageCode) => species.translations?.some(
    (translation) => translation.language_code === languageCode && translation.common_name.trim(),
  ),
);

const getSpeciesAliases = (species: CropSpecies, languageCode: string): string[] => (
  species.translations?.find((translation) => translation.language_code === languageCode)?.synonyms ?? []
);

const computeUndoDeadlineMs = (windowMs: number): number => Date.now() + windowMs;
const remainingUndoMs = (deadlineMs: number): number => deadlineMs - Date.now();


interface SpeciesProposalsPanelProps {
  speciesProposals: CropSpecies[];
  sort: TableSort<SpeciesSortColumn>;
  onSortChange: (sort: TableSort<SpeciesSortColumn>) => void;
  selectedSpeciesIds: Set<number>;
  busyAction: string | null;
  onToggleSelection: (proposalId: number) => void;
  onToggleAllSelection: (completeIds: number[]) => void;
  onOpenBulkApproval: () => void;
  onOpenApproval: (proposal: CropSpecies) => void;
  onReject: (proposal: CropSpecies) => void;
}

const SpeciesProposalsPanel = memo(function SpeciesProposalsPanel({
  speciesProposals,
  sort,
  onSortChange,
  selectedSpeciesIds,
  busyAction,
  onToggleSelection,
  onToggleAllSelection,
  onOpenBulkApproval,
  onOpenApproval,
  onReject,
}: SpeciesProposalsPanelProps) {
  const { t, i18n } = useTranslation('crops');
  const [showAllSpeciesLanguages, setShowAllSpeciesLanguages] = useState(
    () => window.localStorage.getItem(SPECIES_ALL_LANGUAGES_STORAGE_KEY) === 'true',
  );
  const uiLanguage = i18n.resolvedLanguage ?? i18n.language;
  const speciesLanguages = useMemo(
    () => (showAllSpeciesLanguages
      ? SUPPORTED_LANGUAGES.map(({ code }) => code)
      : [normalizeLanguageTag(uiLanguage) ?? 'en']),
    [showAllSpeciesLanguages, uiLanguage],
  );
  const completeSpeciesProposals = useMemo(
    () => speciesProposals.filter(isSpeciesProposalComplete),
    [speciesProposals],
  );
  const selectedSpeciesCount = useMemo(
    () => speciesProposals.filter((proposal) => selectedSpeciesIds.has(proposal.id)).length,
    [selectedSpeciesIds, speciesProposals],
  );
  const allCompleteSelected = completeSpeciesProposals.length > 0
    && completeSpeciesProposals.every((proposal) => selectedSpeciesIds.has(proposal.id));

  const changeShowAllSpeciesLanguages = (show: boolean): void => {
    setShowAllSpeciesLanguages(show);
    window.localStorage.setItem(SPECIES_ALL_LANGUAGES_STORAGE_KEY, String(show));
  };

  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }} data-decision-list="species">
      <Stack direction="row" spacing={1} sx={{ mb: 1.5, alignItems: 'center' }}>
        <GavelOutlinedIcon color="primary" />
        <Typography component="h2" variant="h6" tabIndex={-1} data-decision-heading>{t('library.moderation.species.title')}</Typography>
      </Stack>
      {speciesProposals.length > 0 ? (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap
          sx={{ mb: 1.5, alignItems: { xs: 'stretch', sm: 'center' }, flexWrap: 'wrap' }}>
          <DisabledActionTooltip
            title={busyAction !== null
              ? t('common:disabledReasons.busy')
              : selectedSpeciesCount === 0
                ? t('library.moderation.species.bulkNoneSelected')
                : ''}
          >
            <Button
              size="small"
              variant="contained"
              startIcon={<CheckOutlinedIcon />}
              disabled={busyAction !== null || selectedSpeciesCount === 0}
              onClick={onOpenBulkApproval}
              sx={{ width: { xs: '100%', sm: 'auto' } }}
            >
              {busyAction === 'species-bulk-approve'
                ? t('library.moderation.saving')
                : t('library.moderation.species.bulkApprove', { count: selectedSpeciesCount })}
            </Button>
          </DisabledActionTooltip>
          <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
            {t('library.moderation.species.bulkHint')}
          </Typography>
          <FormControlLabel
            control={(
              <Switch
                size="small"
                checked={showAllSpeciesLanguages}
                onChange={(event) => changeShowAllSpeciesLanguages(event.target.checked)}
              />
            )}
            label={t('library.moderation.species.showAllLanguages')}
            sx={{ mx: 0 }}
          />
        </Stack>
      ) : null}
      {speciesProposals.length === 0 ? (
        <Typography color="text.secondary">{t('library.moderation.species.empty')}</Typography>
      ) : (
        <TableContainer
          role="region" aria-label={t('library.moderation.species.title')} tabIndex={0}
          sx={{ maxWidth: '100%', overflowX: 'auto', position: 'relative', isolation: 'isolate' }}
        >
          <Table
            size="small" aria-label={t('library.moderation.species.title')}
            sx={{ tableLayout: 'fixed', width: {
              xs: 496 + speciesLanguages.length * 140,
              sm: 648 + speciesLanguages.length * 190,
              lg: 864 + speciesLanguages.length * 190,
            } }}
          >
            <colgroup>
              <Box component="col" sx={{ width: 44 }} />
              <Box component="col" sx={{ width: { xs: 88, sm: 220 } }} />
              {speciesLanguages.map((code) => <Box component="col" key={code} sx={{ width: { xs: 140, sm: 190 } }} />)}
              <Box component="col" sx={{ width: 160 }} />
              <Box component="col" sx={{ width: { xs: 160, sm: 180 } }} />
              <Box component="col" sx={{ width: { xs: 44, lg: 260 } }} />
            </colgroup>
            <TableHead>
              <TableRow>
                <TableCell sx={speciesSelectionCellSx}>
                  <Checkbox
                    sx={{ p: 1.25 }} checked={allCompleteSelected}
                    indeterminate={!allCompleteSelected && selectedSpeciesCount > 0}
                    disabled={busyAction !== null || completeSpeciesProposals.length === 0}
                    onChange={() => onToggleAllSelection(completeSpeciesProposals.map((proposal) => proposal.id))}
                    slotProps={{ input: { 'aria-label': t('library.moderation.species.bulkSelectAll') } }}
                  />
                </TableCell>
                <SortableTableCell column="name" sort={sort} onSortChange={onSortChange} sx={speciesIdentityCellSx}>
                  {t('library.moderation.columns.name')}
                </SortableTableCell>
                {speciesLanguages.map((languageCode) => (
                  <TableCell key={languageCode} sx={speciesLanguageCellSx}>
                    {getLanguageDisplayName(languageCode, uiLanguage)}
                  </TableCell>
                ))}
                <SortableTableCell column="proposer" sort={sort} onSortChange={onSortChange} sx={{ width: 160 }}>
                  {t('library.moderation.columns.proposer')}
                </SortableTableCell>
                <TableCell sx={{ width: { xs: 160, sm: 180 } }}>{t('library.moderation.columns.similar')}</TableCell>
                <TableCell align="right" sx={speciesActionsCellSx} aria-label={t('library.moderation.columns.actions')}>
                  <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>
                    {t('library.moderation.columns.actions')}
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {speciesProposals.map((proposal) => {
                const available = SUPPORTED_LANGUAGES.filter(({ code }) => getSpeciesTranslation(proposal, code)).length;
                const completeness = t('library.moderation.species.translationCompleteness', {
                  available, total: SUPPORTED_LANGUAGES.length,
                });
                return <TableRow key={proposal.id} selected={selectedSpeciesIds.has(proposal.id)}
                  data-decision-row={`species:${proposal.id}`}
                  aria-label={proposal.name} tabIndex={-1}>
                  <TableCell sx={speciesSelectionCellSx}>
                    <DisabledActionTooltip title={isSpeciesProposalComplete(proposal)
                      ? '' : t('library.moderation.species.bulkIncomplete')}>
                      <Checkbox
                        sx={{ p: 1.25 }} checked={selectedSpeciesIds.has(proposal.id)}
                        disabled={busyAction !== null || !isSpeciesProposalComplete(proposal)}
                        onChange={() => onToggleSelection(proposal.id)}
                        slotProps={{ input: { 'aria-label': t('library.moderation.species.bulkSelect', { name: proposal.name }) } }}
                      />
                    </DisabledActionTooltip>
                  </TableCell>
                  <TableCell sx={speciesIdentityCellSx}>
                    {proposal.name}
                    {proposal.scientific_name ? (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontStyle: 'italic' }}>
                        {proposal.scientific_name}
                      </Typography>
                    ) : null}
                    {proposal.eppo_code ? (
                      <EppoCodeLink code={proposal.eppo_code} variant="caption" sx={{ display: 'block' }} />
                    ) : null}
                    <AppTooltip title={completeness}>
                      <Typography component="span" tabIndex={0} variant="caption" color="text.secondary"
                        aria-label={completeness} sx={{ display: 'block' }}>
                        {available}/{SUPPORTED_LANGUAGES.length}
                      </Typography>
                    </AppTooltip>
                  </TableCell>
                  {speciesLanguages.map((languageCode) => (
                    <TableCell key={languageCode} sx={speciesLanguageCellSx}>
                      <SpeciesTranslationCell species={proposal} languageCode={languageCode} />
                    </TableCell>
                  ))}
                  <TableCell sx={{ overflowWrap: 'anywhere' }}>
                    {formatModeratedContributorLabel(t, proposal.proposed_by_label, proposal.proposed_by_id)}
                  </TableCell>
                  <TableCell>
                    {(proposal.similar_species ?? []).length > 0
                      ? proposal.similar_species?.map((item) => <Chip key={item.id} size="small" label={item.name} sx={{ mr: 0.5, mb: 0.5 }} />)
                      : t('library.moderation.none')}
                  </TableCell>
                  <TableCell align="right" sx={speciesActionsCellSx}>
                    <Stack direction={{ xs: 'column', lg: 'row' }} spacing={0.5} sx={{ alignItems: 'center', justifyContent: 'flex-end' }}>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : t('library.moderation.approve')}>
                        <Button size="small" variant="contained" sx={speciesActionButtonSx}
                          startIcon={<CheckOutlinedIcon />} disabled={busyAction !== null}
                          aria-label={t('library.moderation.approve')}
                          onClick={() => onOpenApproval(proposal)}>
                          <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>
                            {busyAction === `species-${proposal.id}-approve` ? t('library.moderation.saving') : t('library.moderation.approve')}
                          </Box>
                        </Button>
                      </DisabledActionTooltip>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : t('library.moderation.reject')}>
                        <Button size="small" variant="outlined" color="error" sx={speciesActionButtonSx}
                          startIcon={<CloseOutlinedIcon />} disabled={busyAction !== null}
                          aria-label={t('library.moderation.reject')}
                          onClick={() => onReject(proposal)}>
                          <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>{t('library.moderation.reject')}</Box>
                        </Button>
                      </DisabledActionTooltip>
                    </Stack>
                  </TableCell>
                </TableRow>;
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Paper>
  );
});

interface SpeciesAliasesPanelProps {
  canModerate: boolean;
  aliasSpecies: CropSpecies[];
  busyAction: string | null;
  onAliasSpeciesLoaded: (species: CropSpecies[]) => void;
  onEditSpecies: (speciesId: number) => void;
}

const SpeciesAliasesPanel = memo(function SpeciesAliasesPanel({
  canModerate,
  aliasSpecies,
  busyAction,
  onAliasSpeciesLoaded,
  onEditSpecies,
}: SpeciesAliasesPanelProps) {
  const { t } = useTranslation('crops');
  const [aliasSearch, setAliasSearch] = useState('');
  const [aliasLoading, setAliasLoading] = useState(false);
  const [aliasError, setAliasError] = useState('');

  useEffect(() => {
    if (!canModerate) return undefined;
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      setAliasLoading(true);
      setAliasError('');
      // Retired species stay editable here, unlike in every picker (#2762).
      cropSpeciesAPI.list({ q: aliasSearch.trim(), page_size: ALIAS_SPECIES_PAGE_SIZE, include_retired: true })
        .then((response) => {
          if (cancelled) return;
          onAliasSpeciesLoaded(response.data.results);
        })
        .catch(() => {
          if (cancelled) return;
          onAliasSpeciesLoaded([]);
          setAliasError(t('library.moderation.speciesList.loadError'));
        })
        .finally(() => {
          if (!cancelled) setAliasLoading(false);
        });
    }, ALIAS_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [aliasSearch, canModerate, onAliasSpeciesLoaded, t]);

  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>{t('library.moderation.speciesList.title')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t('library.moderation.speciesList.intro')}
      </Typography>
      <TextField
        label={t('library.moderation.speciesList.searchLabel')}
        helperText={t('library.moderation.speciesList.searchHint')}
        value={aliasSearch}
        size="small"
        fullWidth
        sx={{ mb: 1.5, maxWidth: { sm: 360 } }}
        onChange={(event) => setAliasSearch(event.target.value)}
      />
      {aliasError ? <Alert severity="error" sx={{ mb: 1.5 }}>{aliasError}</Alert> : null}
      {aliasLoading && aliasSpecies.length === 0 ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} />
        </Box>
      ) : aliasSpecies.length === 0 ? (
        <Typography color="text.secondary">{t('library.moderation.speciesList.empty')}</Typography>
      ) : (
        <TableContainer>
          <Table size="small" aria-label={t('library.moderation.speciesList.title')}>
            <TableHead>
              <TableRow>
                <TableCell>{t('library.moderation.columns.name')}</TableCell>
                <TableCell>{t('library.moderation.speciesList.column')}</TableCell>
                <TableCell align="right" sx={aliasActionsCellSx} aria-label={t('library.moderation.columns.actions')}>
                  <Box component="span" sx={aliasActionLabelSx}>{t('library.moderation.columns.actions')}</Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {aliasSpecies.map((species) => {
                const aliases = SUPPORTED_LANGUAGES.flatMap(
                  ({ code }) => getSpeciesAliases(species, code),
                );
                return (
                  <TableRow key={species.id}>
                    <TableCell>
                      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}>
                        <span>{species.display_name || species.name}</span>
                        {species.is_species_group ? (
                          <Chip
                            size="small"
                            color="info"
                            variant="outlined"
                            label={t('library.speciesGroup.badge')}
                          />
                        ) : null}
                        {species.is_retired ? (
                          <Chip
                            size="small"
                            variant="outlined"
                            label={t('library.moderation.speciesList.retired')}
                          />
                        ) : null}
                      </Box>
                      {species.scientific_name ? (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontStyle: 'italic' }}>
                          {species.scientific_name}
                        </Typography>
                      ) : null}
                      {species.species_group && !species.is_species_group ? (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          {t('library.speciesGroup.belongsToSummary', {
                            group: species.species_group.display_name || species.species_group.name,
                            count: species.species_group.member_count,
                          })}
                        </Typography>
                      ) : null}
                      {species.eppo_code ? (
                        <EppoCodeLink code={species.eppo_code} variant="caption" sx={{ display: 'block' }} />
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {aliases.length > 0
                        ? aliases.map((alias) => (
                          <Chip key={alias} size="small" label={alias} sx={{ mr: 0.5, mb: 0.5 }} />
                        ))
                        : t('library.moderation.speciesList.none')}
                    </TableCell>
                    <TableCell align="right" sx={aliasActionsCellSx}>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<EditOutlinedIcon />}
                          disabled={busyAction !== null}
                          aria-label={t('library.moderation.speciesList.edit')}
                          sx={aliasEditButtonSx}
                          onClick={() => onEditSpecies(species.id)}
                        >
                          <Box component="span" sx={aliasActionLabelSx}>
                            {t('library.moderation.speciesList.edit')}
                          </Box>
                        </Button>
                      </DisabledActionTooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Paper>
  );
});

interface RemovedCropsPanelProps {
  removedCrops: PublicCrop[];
  locale: string;
  busyAction: string | null;
  formatDate: (value?: string | null) => string;
  onRestore: (crop: PublicCrop) => void;
}

const RemovedCropsPanel = memo(function RemovedCropsPanel({
  removedCrops,
  locale,
  busyAction,
  formatDate,
  onRestore,
}: RemovedCropsPanelProps) {
  const { t } = useTranslation('crops');
  const [sort, setSort] = useStoredTableSort('removed', REMOVED_SORT_COLUMNS, DEFAULT_REMOVED_SORT);
  const sortedByName = useMemo(
    () => sortRows(removedCrops, removedCropName, 'asc', locale),
    [locale, removedCrops],
  );
  const sortedCrops = useMemo(() => {
    if (isSameSort(sort, DEFAULT_REMOVED_SORT)) return sortedByName;
    const values: Record<RemovedSortColumn, (crop: PublicCrop) => SortValue> = {
      name: removedCropName,
      reason: (crop) => (crop.removal_reason ? t(`library.removeReasons.${crop.removal_reason}`) : null),
      date: (crop) => dateSortValue(crop.updated_at),
    };
    return sortRows(sortedByName, values[sort.column], sort.direction, locale);
  }, [locale, sort, sortedByName, t]);
  const sortHeaderProps = (column: RemovedSortColumn) => ({ column, sort, onSortChange: setSort });
  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }} data-decision-list="removed">
      <Typography component="h2" variant="h6" sx={{ mb: 1.5 }} tabIndex={-1} data-decision-heading>
        {t('library.moderation.removed.title')}
      </Typography>
      {removedCrops.length === 0 ? (
        <Typography color="text.secondary">{t('library.moderation.removed.empty')}</Typography>
      ) : (
        <TableContainer>
          <Table size="small" aria-label={t('library.moderation.removed.title')}>
            <TableHead>
              <TableRow>
                <SortableTableCell {...sortHeaderProps('name')}>{t('library.moderation.columns.name')}</SortableTableCell>
                <SortableTableCell {...sortHeaderProps('reason')}>{t('library.moderation.removed.reason')}</SortableTableCell>
                <SortableTableCell {...sortHeaderProps('date')}>{t('library.moderation.columns.date')}</SortableTableCell>
                <TableCell align="right">{t('library.moderation.columns.actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sortedCrops.map((crop) => (
                <TableRow key={crop.id} data-decision-row={`crop:${crop.id}`} tabIndex={-1}
                  aria-label={removedCropName(crop)}>
                  <TableCell>
                    {crop.display_name || crop.name}
                    {crop.variety ? ` · ${crop.variety}` : ''}
                  </TableCell>
                  <TableCell>
                    {crop.removal_reason ? t(`library.removeReasons.${crop.removal_reason}`) : t('library.moderation.none')}
                    {crop.replaced_by ? (
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        data-testid="removed-entry-successors"
                      >
                        {formatSpeciesChangePointer(crop.replaced_by, t)}
                      </Typography>
                    ) : null}
                  </TableCell>
                  <TableCell>{formatDate(crop.updated_at)}</TableCell>
                  <TableCell align="right">
                    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                        <Button
                          size="small"
                          variant="contained"
                          startIcon={<RestoreOutlinedIcon />}
                          disabled={busyAction !== null}
                          onClick={() => onRestore(crop)}
                        >
                          {busyAction === `removed-${crop.id}-restore` ? t('library.moderation.saving') : t('library.moderation.removed.restore')}
                        </Button>
                      </DisabledActionTooltip>
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Paper>
  );
});

interface ModeratorRequestsPanelProps {
  moderatorRequests: PublicLibraryModeratorRequest[];
  locale: string;
  busyAction: string | null;
  formatDate: (value?: string | null) => string;
  onReview: (request: PublicLibraryModeratorRequest, action: 'approve' | 'reject') => void;
}

const ModeratorRequestsPanel = memo(function ModeratorRequestsPanel({
  moderatorRequests,
  locale,
  busyAction,
  formatDate,
  onReview,
}: ModeratorRequestsPanelProps) {
  const { t } = useTranslation('crops');
  const [sort, setSort] = useStoredTableSort('requests', REQUEST_SORT_COLUMNS, DEFAULT_REQUEST_SORT);
  const sortedRequests = useMemo(() => {
    const values: Record<RequestSortColumn, (request: PublicLibraryModeratorRequest) => SortValue> = {
      user: (request) => request.user_label,
      date: (request) => dateSortValue(request.created_at),
    };
    return sortRows(moderatorRequests, values[sort.column], sort.direction, locale);
  }, [locale, moderatorRequests, sort]);
  return (
    <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }} data-decision-list="requests">
      <Typography component="h2" variant="h6" sx={{ mb: 1.5 }} tabIndex={-1} data-decision-heading>
        {t('library.moderation.requests.title')}
      </Typography>
      {moderatorRequests.length === 0 ? (
        <Typography color="text.secondary">{t('library.moderation.requests.empty')}</Typography>
      ) : (
        <TableContainer>
          <Table size="small" aria-label={t('library.moderation.requests.title')}>
            <TableHead>
              <TableRow>
                <SortableTableCell column="user" sort={sort} onSortChange={setSort}>
                  {t('library.moderation.columns.user')}
                </SortableTableCell>
                <TableCell>{t('library.moderation.columns.motivation')}</TableCell>
                <SortableTableCell column="date" sort={sort} onSortChange={setSort}>
                  {t('library.moderation.columns.date')}
                </SortableTableCell>
                <TableCell align="right">{t('library.moderation.columns.actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sortedRequests.map((request) => (
                <TableRow key={request.id} data-decision-row={`request:${request.id}`}
                  aria-label={request.user_label} tabIndex={-1}>
                  <TableCell>{request.user_label}</TableCell>
                  <TableCell sx={{ maxWidth: 420, whiteSpace: 'pre-wrap' }}>{request.motivation}</TableCell>
                  <TableCell>{formatDate(request.created_at)}</TableCell>
                  <TableCell align="right">
                    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                        <Button
                          size="small"
                          variant="contained"
                          startIcon={<CheckOutlinedIcon />}
                          disabled={busyAction !== null}
                          onClick={() => onReview(request, 'approve')}
                        >
                          {busyAction === `request-${request.id}-approve` ? t('library.moderation.saving') : t('library.moderation.approve')}
                        </Button>
                      </DisabledActionTooltip>
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                        <Button
                          size="small"
                          variant="outlined"
                          color="error"
                          startIcon={<CloseOutlinedIcon />}
                          disabled={busyAction !== null}
                          onClick={() => onReview(request, 'reject')}
                        >
                          {t('library.moderation.reject')}
                        </Button>
                      </DisabledActionTooltip>
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Paper>
  );
});

export default function PublicLibraryModerationPage() {
  const { user } = useAuth();
  const { t, i18n } = useTranslation('crops');
  const [speciesProposals, setSpeciesProposals] = useState<CropSpecies[]>([]);
  const [selectedSpeciesIds, setSelectedSpeciesIds] = useState<Set<number>>(new Set());
  const [bulkApprovalOpen, setBulkApprovalOpen] = useState(false);
  const [moderatorRequests, setModeratorRequests] = useState<PublicLibraryModeratorRequest[]>([]);
  const [removedCrops, setRemovedCrops] = useState<PublicCrop[]>([]);
  // Open work per tab; the lists may show only the first page of it.
  const [openContributionCount, setOpenContributionCount] = useState(0);
  const [newRepliesCount, setNewRepliesCount] = useState(0);
  const contributionCountSeqRef = useRef(0);
  const [speciesProposalCount, setSpeciesProposalCount] = useState(0);
  const [moderatorRequestCount, setModeratorRequestCount] = useState(0);
  const [plantHealthProposalCount, setPlantHealthProposalCount] = useState(0);
  const plantHealthCountSeqRef = useRef(0);
  // Removed crops wait for the live feed above them, so it cannot push them away.
  const [liveFeedLoaded, setLiveFeedLoaded] = useState(false);
  const [changeProposals, setChangeProposals] = useState<PublicCropChangeProposal[]>([]);
  const [changePackages, setChangePackages] = useState<PublicCropChangePackage[]>([]);
  const [aiSuggestionEvaluation, setAiSuggestionEvaluation] = useState<
    PublicCropModerationSuggestionEvaluation | null
  >(null);
  const [proposalStatusView, setProposalStatusView] = useState<ChangeProposalQueueStatusView>('pending');
  const [proposalsLoading, setProposalsLoading] = useState(false);
  const proposalStatusRef = useRef<ChangeProposalQueueStatusView>('pending');
  const proposalRequestSeqRef = useRef(0);
  const packagesRequestSeqRef = useRef(0);
  const loadRequestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const loadQueuesRef = useRef<() => Promise<void>>(async () => undefined);
  const captureDecisionFocus = useDecisionFocus();
  const [pendingSpeciesRejection, setPendingSpeciesRejection] = useState<
    { proposal: CropSpecies; entryCount: number } | null
  >(null);
  // Only the first load replaces the page with a spinner (#2935).
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [approvalProposal, setApprovalProposal] = useState<CropSpecies | null>(null);
  const [approvalTranslations, setApprovalTranslations] = useState<SpeciesApprovalTranslations>(
    createEmptySpeciesApprovalTranslations,
  );
  const [approvalScientificName, setApprovalScientificName] = useState('');
  const [approvalEppoCode, setApprovalEppoCode] = useState('');
  // Information about published species sharing the entered Latin name (never blocks the approval).
  const [sharedScientificNameReview, setSharedScientificNameReview] = useState<SharedScientificNameReview | null>(null);
  // Set after a real duplicate signal (409); the next approval then carries the confirmation.
  const [sharedScientificNameConflict, setSharedScientificNameConflict] = useState<SharedScientificNameReview | null>(null);
  const sharedScientificNameAlertRef = useRef<HTMLDivElement | null>(null);
  const missingName = (language: RequiredSpeciesLanguage): string => (
    approvalTranslations[language].commonName.trim() ? '' : t('library.moderation.species.commonNameRequired')
  );
  // In the order of the fields in the approval dialog.
  const approvalFields = useSubmitFieldErrors({
    eppo: isInvalidEppoCodeInput(approvalEppoCode) ? t('library.moderation.species.eppoErrors.invalidCode') : '',
    ...mapRequiredSpeciesLanguages(missingName),
  });
  const resetApprovalFields = approvalFields.reset;
  const approvingSpeciesRef = useRef(false);
  const [aliasSpecies, setAliasSpecies] = useState<CropSpecies[]>([]);
  const [editedSpeciesId, setEditedSpeciesId] = useState<number | null>(null);

  const [trustUserId, setTrustUserId] = useState<number | null>(null);
  const { rememberOrigin: rememberTrustOrigin, restoreFocus: restoreTrustFocus } = useTrustDialogFocus();
  const openTrustDialog = useCallback((userId: number): void => {
    rememberTrustOrigin(userId);
    setTrustUserId(userId);
  }, [rememberTrustOrigin]);
  const closeTrustDialog = useCallback((): void => {
    setTrustUserId(null);
    restoreTrustFocus();
  }, [restoreTrustFocus]);
  const [contributionRefreshToken, setContributionRefreshToken] = useState(0);
  const [pendingDecisionUndos, setPendingDecisionUndos] = useState<Array<
    | {
        target: 'contribution';
        kind: 'approve' | 'reject';
        publicCropId: number;
        proposalId: number;
        token: string;
        messageKey: string;
        deadlineMs: number;
        retryNonce: number;
        autoHideDurationMs: number;
        updatedAt?: string;
        revision?: number;
      }
    | {
        target: 'species';
        kind: 'reject';
        speciesId: number;
        token: string;
        messageKey: string;
        deadlineMs: number;
        retryNonce: number;
        autoHideDurationMs: number;
      }
  >>([]);
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [requestedReview, setRequestedReview] = useState<PublicCropChangeProposal | null>(null);

  const canModerate = Boolean(user?.is_public_library_moderator || user?.is_staff || user?.is_superuser);
  const contributorTrustEnabled = isContributorTrustEnabled(user);
  const canManageRequests = Boolean(user?.is_staff || user?.is_superuser);
  const showContributorsTab = canModerate;
  const availableTabs = MODERATION_TABS.filter((tab) => tab !== 'contributors' || showContributorsTab);
  const activeTab = resolveModerationTab(searchParams, availableTabs);

  const uiLanguage = i18n.resolvedLanguage ?? i18n.language;
  const selectTab = useCallback((tab: ModerationTab): void => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('contributionId');
      next.delete('speciesId');
      next.set(MODERATION_TAB_PARAM, tab);
      return next;
    });
  }, [setSearchParams]);

  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage);
  const formatDate = useCallback((value?: string | null): string => {
    if (!value) {
      return t('library.moderation.unknownDate');
    }
    return formatCalendarDate(value);
  }, [t]);

  const fetchProposalsForStatus = useCallback(async (statusView: ChangeProposalQueueStatusView): Promise<PublicCropChangeProposal[]> => {
    // Prepared changes are listed in their package rows instead (#2931).
    const { results } = await publicCropAPI.allPendingChangeProposals(
      statusView === 'pending' ? { without_packages: 1 } : { status: statusView },
    );
    return uniqueById(results);
  }, []);

  const loadChangePackages = useCallback(async (): Promise<void> => {
    const seq = ++packagesRequestSeqRef.current;
    const { data } = await publicCropAPI.changePackages();
    if (seq === packagesRequestSeqRef.current) setChangePackages(data.results);
  }, []);

  /** Refreshes the shown queue view after a message, keeping the review dialog open (#2753). */
  const refreshProposalsQuietly = useCallback(async (): Promise<void> => {
    const seq = ++proposalRequestSeqRef.current;
    try {
      const results = await fetchProposalsForStatus(proposalStatusRef.current);
      if (seq === proposalRequestSeqRef.current) {
        setChangeProposals(results);
        if (proposalStatusRef.current === 'new_replies') setNewRepliesCount(results.length);
      }
      await loadChangePackages();
    } catch {
      // The dialog already reported the message itself; the list refreshes on the next load.
    }
  }, [fetchProposalsForStatus, loadChangePackages]);

  // A reply notification links here with the contribution to open (#2753).
  const requestedContributionId = Number(searchParams.get('contributionId'));
  useEffect(() => {
    if (!canModerate || !Number.isInteger(requestedContributionId) || requestedContributionId <= 0) return undefined;
    let cancelled = false;
    publicCropAPI.moderatorContributionMessages(requestedContributionId)
      .then(({ data }) => {
        if (!cancelled && data.proposal) setRequestedReview(data.proposal);
      })
      .catch(() => {
        if (!cancelled) showGlobalSnackbar({ message: t('library.contributionMessages.loadError'), severity: 'error' });
      })
      .finally(() => {
        if (cancelled) return;
        setSearchParams((previous) => {
          const next = new URLSearchParams(previous);
          next.delete('contributionId');
          next.set(MODERATION_TAB_PARAM, 'contributions');
          return next;
        }, { replace: true });
      });
    return () => { cancelled = true; };
  }, [canModerate, requestedContributionId, setSearchParams, t]);

  // A link in the shared Latin name notice opens that species' editor (new tab).
  const requestedSpeciesId = Number(searchParams.get('speciesId'));
  useEffect(() => {
    if (!canModerate || !searchParams.has('speciesId')) return;
    if (Number.isInteger(requestedSpeciesId) && requestedSpeciesId > 0) setEditedSpeciesId(requestedSpeciesId);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete('speciesId');
      next.set(MODERATION_TAB_PARAM, 'species');
      return next;
    }, { replace: true });
  }, [canModerate, requestedSpeciesId, searchParams, setSearchParams]);

  const handleReviewDialogOpenChange = useCallback((open: boolean) => {
    setReviewDialogOpen(open);
    if (open) setRequestedReview(null);
  }, []);

  const loadContributionCounts = useCallback((isCurrent: () => boolean = () => true): Promise<void> => {
    const seq = ++contributionCountSeqRef.current;
    // A count is only a hint on a tab or view switch; without one the label stands alone.
    return fetchContributionCounts()
      .then((counts) => {
        if (seq !== contributionCountSeqRef.current || !isCurrent()) return;
        setOpenContributionCount(counts.open);
        setNewRepliesCount(counts.newReplies);
      })
      .catch(() => undefined);
  }, []);

  const loadPlantHealthProposalCount = useCallback((): Promise<void> => {
    const seq = ++plantHealthCountSeqRef.current;
    return plantHealthAPI.list({ status: 'proposed', include_proposed: true, page_size: 1 })
      .then(({ data }) => { if (seq === plantHealthCountSeqRef.current) setPlantHealthProposalCount(data.count); })
      .catch(() => undefined);
  }, []);

  /**
   * Loads every queue of the page. After the first load it runs behind the
   * shown lists; a response overtaken by a newer request is dropped.
   */
  const loadQueues = useCallback(async (): Promise<void> => {
    if (!canModerate) {
      setLoading(false);
      return;
    }
    const seq = ++loadRequestSeqRef.current;
    const isCurrent = (): boolean => seq === loadRequestSeqRef.current;
    // Optional context (#2751): loaded alongside, never holding up the queue,
    // which works the same without these totals.
    publicCropAPI.moderationSuggestionEvaluation()
      .then(({ data }) => setAiSuggestionEvaluation(data))
      .catch(() => undefined);
    const proposalSeq = ++proposalRequestSeqRef.current;
    const outcomes = await Promise.allSettled([
      cropSpeciesAPI.listAll({ status: 'proposed', include_proposed: true }).then((data) => {
        if (!isCurrent()) return;
        const proposals = uniqueById(data.results);
        setSpeciesProposals(proposals);
        setSpeciesProposalCount(data.count ?? proposals.length);
        // Drop selections of proposals that are gone (approved, rejected) or
        // no longer complete, so the bulk action never acts on a stale row.
        setSelectedSpeciesIds((previous) => new Set(
          proposals
            .filter((proposal) => previous.has(proposal.id) && isSpeciesProposalComplete(proposal))
            .map((proposal) => proposal.id),
        ));
      }),
      canManageRequests
        ? publicLibraryModeratorRequestAPI.list({ status: 'pending' }).then(({ data }) => {
          if (!isCurrent()) return;
          setModeratorRequests(data.results);
          setModeratorRequestCount(data.count ?? data.results.length);
        })
        : Promise.resolve().then(() => {
          setModeratorRequests([]);
          setModeratorRequestCount(0);
        }),
      publicCropAPI.listAll({ status: 'removed' }).then(({ results }) => {
        if (isCurrent()) setRemovedCrops(results);
      }),
      fetchProposalsForStatus(proposalStatusRef.current)
        .then((results) => {
          if (proposalSeq === proposalRequestSeqRef.current) setChangeProposals(results);
        })
        .finally(() => {
          // This request may have overtaken a status view switch.
          if (proposalSeq === proposalRequestSeqRef.current) setProposalsLoading(false);
        }),
      loadChangePackages(),
      loadContributionCounts(isCurrent),
      loadPlantHealthProposalCount(),
    ]);
    if (!isCurrent()) return;
    if (outcomes.every((outcome) => outcome.status === 'fulfilled')) {
      setError('');
    } else if (!hasLoadedRef.current) {
      setError(t('library.moderation.loadError'));
    } else {
      // Shown where the moderator is, without moving the lists.
      showGlobalSnackbar({
        message: t('library.moderation.loadError'),
        severity: 'error',
        actionLabel: t('common:runtime.retryAction'),
        onAction: () => { void loadQueuesRef.current(); },
      });
    }
    hasLoadedRef.current = true;
    setLoading(false);
  }, [
    canManageRequests, canModerate, fetchProposalsForStatus, loadChangePackages,
    loadContributionCounts, loadPlantHealthProposalCount, t,
  ]);

  /** Refreshes counts and lists after a decision, behind the rows already updated. */
  const refreshAfterDecision = useCallback((): void => {
    setContributionRefreshToken((value) => value + 1);
    void loadQueues();
  }, [loadQueues]);

  const removeSpeciesProposals = useCallback((ids: number[]): void => {
    setSpeciesProposals((previous) => previous.filter((proposal) => !ids.includes(proposal.id)));
    setSpeciesProposalCount((previous) => Math.max(previous - ids.length, 0));
    setSelectedSpeciesIds((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
  }, []);

  const removePackagedChanges = useCallback((ids: number[]): void => {
    setChangePackages((previous) => previous.flatMap((changePackage) => {
      const proposals = changePackage.proposals.filter((proposal) => !ids.includes(proposal.id));
      const removed = changePackage.proposals.length - proposals.length;
      if (removed === 0) return [changePackage];
      return proposals.length > 0
        ? [{ ...changePackage, proposals, pending_count: changePackage.pending_count - removed }]
        : [];
    }));
  }, []);

  /**
   * Shows a decision at once, so the decided row is never offered again, even
   * if the refresh fails. The "new replies" view keeps decided contributions.
   */
  const applyContributionDecision = useCallback((
    ids: number[],
    status: PublicCropChangeProposal['status'],
  ): void => {
    setChangeProposals((previous) => (
      proposalStatusRef.current === 'new_replies'
        ? previous.map((proposal) => (ids.includes(proposal.id) ? { ...proposal, status } : proposal))
        : previous.filter((proposal) => !ids.includes(proposal.id))
    ));
    removePackagedChanges(ids);
    // The "new replies" view may keep counting a decided row; the refresh settles it.
    if (status !== 'pending' && proposalStatusRef.current === 'pending') {
      setOpenContributionCount((previous) => Math.max(previous - ids.length, 0));
    }
  }, [removePackagedChanges]);

  const handleProposalStatusChange = useCallback(async (nextStatus: ChangeProposalQueueStatusView): Promise<void> => {
    proposalStatusRef.current = nextStatus;
    setProposalStatusView(nextStatus);
    setProposalsLoading(true);
    const seq = ++proposalRequestSeqRef.current;
    try {
      const results = await fetchProposalsForStatus(nextStatus);
      if (seq === proposalRequestSeqRef.current) {
        setChangeProposals(results);
        if (nextStatus === 'new_replies') setNewRepliesCount(results.length);
      }
    } catch {
      if (seq === proposalRequestSeqRef.current) {
        showGlobalSnackbar({ message: t('library.moderation.loadError'), severity: 'error' });
      }
    } finally {
      if (seq === proposalRequestSeqRef.current) {
        setProposalsLoading(false);
      }
    }
  }, [fetchProposalsForStatus, t]);

  useEffect(() => {
    loadQueuesRef.current = loadQueues;
    void loadQueues();
  }, [loadQueues]);

  useEffect(() => {
    // On a phone the dialog is scrolled to its buttons; bring the reason for the changed button into view.
    if (sharedScientificNameConflict) sharedScientificNameAlertRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [sharedScientificNameConflict]);

  const approvalProposalId = approvalProposal?.id ?? null;
  useEffect(() => {
    const scientificName = approvalScientificName.trim();
    if (approvalProposalId === null || !scientificName) return undefined;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      void Promise.resolve()
        .then(() => cropSpeciesAPI.sharedScientificName(approvalProposalId, scientificName, controller.signal))
        .then(({ data }) => setSharedScientificNameReview(data))
        .catch(() => undefined); // The information is optional; the approval answers the real conflicts itself.
    }, SHARED_NAME_LOOKUP_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [approvalProposalId, approvalScientificName]);

  const openSpeciesApproval = useCallback((proposal: CropSpecies): void => {
    setApprovalProposal(proposal);
    setApprovalScientificName(proposal.scientific_name ?? '');
    setApprovalEppoCode(proposal.eppo_code ?? '');
    resetApprovalFields();
    setSharedScientificNameConflict(null);
    setSharedScientificNameReview(null);
    setApprovalTranslations(getInitialSpeciesApprovalTranslations(
      proposal, proposal.name, uiLanguage,
    ));
  }, [resetApprovalFields, uiLanguage]);

  const closeSpeciesApproval = (): void => {
    if (busyAction !== null) return;
    setApprovalProposal(null);
  };

  const approveSpecies = async (): Promise<void> => {
    if (!approvalProposal || approvingSpeciesRef.current || !approvalFields.validate()) return;
    approvingSpeciesRef.current = true;
    const normalizedEppoCode = normalizeEppoCode(approvalEppoCode);
    const eppoChanged = normalizedEppoCode !== normalizeEppoCode(approvalProposal.eppo_code);
    const restoreFocus = captureDecisionFocus('species', `species:${approvalProposal.id}`);
    setBusyAction(`species-${approvalProposal.id}-approve`);
    try {
      await cropSpeciesAPI.approve(
        approvalProposal.id,
        '',
        buildSpeciesApprovalPayload(approvalTranslations),
        {
          scientificName: approvalScientificName.trim(),
          confirmSharedScientificName: sharedScientificNameConflict !== null,
          ...(eppoChanged ? { eppoCode: normalizedEppoCode, eppoSourceUrl: deriveEppoSourceUrl(normalizedEppoCode) } : {}),
        },
      );
      showGlobalSnackbar({ message: t('library.moderation.species.approveSuccess'), severity: 'success' });
      setApprovalProposal(null);
      removeSpeciesProposals([approvalProposal.id]);
      refreshAfterDecision();
    } catch (approvalError) {
      const conflict = getSharedScientificNameConflict(approvalError);
      if (conflict) setSharedScientificNameConflict(conflict);
      else showGlobalSnackbar({ message: t('library.moderation.actionError'), severity: 'error' });
    } finally {
      approvingSpeciesRef.current = false;
      setBusyAction(null);
      restoreFocus();
    }
  };

  const [speciesSort, setSpeciesSort] = useStoredTableSort('species', SPECIES_SORT_COLUMNS, DEFAULT_SPECIES_SORT);
  const sortedSpeciesProposals = useMemo(() => {
    // The server's own order, by the shown name, stays as delivered.
    if (isSameSort(speciesSort, DEFAULT_SPECIES_SORT)) return speciesProposals;
    const values: Record<SpeciesSortColumn, (species: CropSpecies) => SortValue> = {
      name: (species) => species.name,
      proposer: (species) => formatModeratedContributorLabel(t, species.proposed_by_label, species.proposed_by_id),
    };
    return sortRows(speciesProposals, values[speciesSort.column], speciesSort.direction, locale);
  }, [locale, speciesProposals, speciesSort, t]);

  // In the visible order.
  const selectedSpeciesProposals = useMemo(
    () => sortedSpeciesProposals.filter((proposal) => selectedSpeciesIds.has(proposal.id)),
    [selectedSpeciesIds, sortedSpeciesProposals],
  );

  const toggleSpeciesSelection = useCallback((proposalId: number): void => {
    setSelectedSpeciesIds((previous) => {
      const next = new Set(previous);
      if (next.has(proposalId)) next.delete(proposalId);
      else next.add(proposalId);
      return next;
    });
  }, []);

  const toggleAllSpeciesSelection = useCallback((completeIds: number[]): void => {
    setSelectedSpeciesIds((previous) => {
      const allSelected = completeIds.length > 0 && completeIds.every((id) => previous.has(id));
      return allSelected ? new Set() : new Set(completeIds);
    });
  }, []);

  const openBulkApproval = useCallback((): void => {
    setBulkApprovalOpen(true);
  }, []);

  /**
   * Approves the selected proposals one by one with their stored names,
   * synonyms and regional names — the same payload the single dialog would
   * send unchanged — so one failure (e.g. a duplicate name) never blocks the
   * others. Failed proposals stay selected for a retry or a closer look.
   */
  const approveSelectedSpecies = async (): Promise<void> => {
    setBulkApprovalOpen(false);
    const restoreFocus = captureDecisionFocus('species', `species:${selectedSpeciesProposals[0]?.id}`);
    setBusyAction('species-bulk-approve');
    const languageCode = i18n.resolvedLanguage ?? i18n.language;
    const failed: string[] = [];
    const approvedIds: number[] = [];
    for (const proposal of selectedSpeciesProposals) {
      try {
        await cropSpeciesAPI.approve(
          proposal.id,
          '',
          buildSpeciesApprovalPayload(getInitialSpeciesApprovalTranslations(proposal, proposal.name, languageCode)),
        );
        approvedIds.push(proposal.id);
      } catch {
        failed.push(proposal.name);
      }
    }
    const approvedCount = selectedSpeciesProposals.length - failed.length;
    if (failed.length === 0) {
      showGlobalSnackbar({
        message: t('library.moderation.species.bulkApproveSuccess', { count: approvedCount }),
        severity: 'success',
      });
    } else {
      showGlobalSnackbar({
        message: t('library.moderation.species.bulkApprovePartial', {
          count: approvedCount, failed: failed.length, names: failed.join(', '),
        }),
        severity: 'error',
      });
    }
    removeSpeciesProposals(approvedIds);
    refreshAfterDecision();
    setBusyAction(null);
    restoreFocus();
  };

  const rejectSpecies = useCallback(async (proposal: CropSpecies, restoreFocus: () => void): Promise<void> => {
    setBusyAction(`species-${proposal.id}-reject`);
    try {
      const { data } = await cropSpeciesAPI.reject(proposal.id);
      if (data?.rejection_undo?.token) {
        const windowMs = Math.max((data.rejection_undo.window_seconds ?? 12) * 1000, 1000);
        setPendingDecisionUndos((previous) => [...previous, {
          target: 'species',
          kind: 'reject',
          speciesId: proposal.id,
          token: data.rejection_undo!.token,
          messageKey: 'library.moderation.species.rejectSuccess',
          deadlineMs: computeUndoDeadlineMs(windowMs),
          retryNonce: 0,
          autoHideDurationMs: Math.min(DELETE_UNDO_DURATION_MS, windowMs),
        }]);
      } else {
        showGlobalSnackbar({ message: t('library.moderation.species.rejectSuccess'), severity: 'success' });
      }
      removeSpeciesProposals([proposal.id]);
      refreshAfterDecision();
    } catch {
      showGlobalSnackbar({ message: t('library.moderation.actionError'), severity: 'error' });
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [refreshAfterDecision, removeSpeciesProposals, t]);

  // Rejecting also removes the entries published under the species (#3245), so
  // those are counted first and the moderator confirms; without any, it applies at once.
  const handleRejectSpecies = useCallback((proposal: CropSpecies): void => {
    const restoreFocus = captureDecisionFocus('species', `species:${proposal.id}`);
    setBusyAction(`species-${proposal.id}-reject`);
    void publicCropAPI.list({ crop_species: proposal.id, page_size: 1 })
      .then(async ({ data }) => {
        if (!data.count) {
          await rejectSpecies(proposal, restoreFocus);
          return;
        }
        setPendingSpeciesRejection({ proposal, entryCount: data.count });
        setBusyAction(null);
      })
      .catch(() => {
        showGlobalSnackbar({ message: t('library.moderation.actionError'), severity: 'error' });
        setBusyAction(null);
        restoreFocus();
      });
  }, [captureDecisionFocus, rejectSpecies, t]);

  const closeSpeciesRejection = (confirmed: boolean): void => {
    const pending = pendingSpeciesRejection;
    if (!pending) return;
    const { proposal } = pending;
    const restoreFocus = captureDecisionFocus('species', `species:${proposal.id}`);
    setPendingSpeciesRejection(null);
    if (confirmed) void rejectSpecies(proposal, restoreFocus);
    else restoreFocus();
  };

  // Enter submits like the button; noValidate keeps the browser's bubble away.
  const approvalFormProps = {
    component: 'form' as const,
    noValidate: true,
    onSubmit: (event: FormEvent): void => {
      event.preventDefault();
      void approveSpecies();
    },
  };

  const changeApprovalTranslation = (
    languageCode: RequiredSpeciesLanguage, patch: Partial<SpeciesApprovalTranslation>,
  ): void => {
    setApprovalTranslations((previous) => ({
      ...previous,
      [languageCode]: { ...previous[languageCode], ...patch },
    }));
  };

  const reviewModeratorRequest = useCallback(async (
    request: PublicLibraryModeratorRequest,
    action: 'approve' | 'reject',
  ): Promise<void> => {
    const restoreFocus = captureDecisionFocus('requests', `request:${request.id}`);
    setBusyAction(`request-${request.id}-${action}`);
    try {
      if (action === 'approve') {
        await publicLibraryModeratorRequestAPI.approve(request.id);
      } else {
        await publicLibraryModeratorRequestAPI.reject(request.id);
      }
      showGlobalSnackbar({ message: t(`library.moderation.requests.${action}Success`), severity: 'success' });
      setModeratorRequests((previous) => previous.filter((item) => item.id !== request.id));
      setModeratorRequestCount((previous) => Math.max(previous - 1, 0));
      refreshAfterDecision();
    } catch {
      showGlobalSnackbar({ message: t('library.moderation.actionError'), severity: 'error' });
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [captureDecisionFocus, refreshAfterDecision, t]);

  const handleReviewModeratorRequest = useCallback((
    request: PublicLibraryModeratorRequest,
    action: 'approve' | 'reject',
  ): void => {
    void reviewModeratorRequest(request, action);
  }, [reviewModeratorRequest]);

  const loadProposalReview = useCallback(
    async (proposal: PublicCropChangeProposal): Promise<PublicCropProposalReview> => (
      (await publicCropAPI.changeProposalReview(proposal.public_crop, proposal.id)).data
    ),
    [],
  );

  const reviewChangeProposal = useCallback(async (
    proposal: PublicCropChangeProposal,
    action: 'approve' | 'reject',
    reviewNote: string,
    details: ChangeProposalReviewDetails,
  ): Promise<boolean> => {
    const restoreFocus = captureDecisionFocus('contributions', `proposal:${proposal.id}`);
    setBusyAction(`proposal-${proposal.id}-${action}`);
    try {
      // Only the AI suggestion shown in the dialog is compared with the decision (#2751).
      const reviewed = {
        ...reviewedProposalState(proposal, details.review),
        ...(details.aiSuggestionSubmittedAt
          ? { ai_suggestion_submitted_at: details.aiSuggestionSubmittedAt } : {}),
      };
      if (action === 'approve') {
        const { data } = details.groupProvenance
          ? await publicCropAPI.approveChangeProposal(
            proposal.public_crop,
            proposal.id,
            reviewNote,
            reviewed,
            details.groupDecisions,
            details.groupProvenance,
          )
          : await publicCropAPI.approveChangeProposal(
            proposal.public_crop,
            proposal.id,
            reviewNote,
            reviewed,
            details.groupDecisions,
          );
        const messageKey = details.groupDecisions?.some((item) => item.decision === 'reject')
          ? 'library.moderation.contributions.groups.partialSuccess'
          : 'library.moderation.contributions.approveSuccess';
        if (data?.approval_undo?.token) {
          const windowMs = Math.max((data.approval_undo.window_seconds ?? 12) * 1000, 1000);
          setPendingDecisionUndos((previous) => [...previous, {
            target: 'contribution',
            kind: 'approve',
            publicCropId: proposal.public_crop,
            proposalId: proposal.id,
            token: data.approval_undo!.token,
            messageKey,
            deadlineMs: computeUndoDeadlineMs(windowMs),
            retryNonce: 0,
            autoHideDurationMs: Math.min(DELETE_UNDO_DURATION_MS, windowMs),
            updatedAt: data.updated_at,
            revision: data.revision,
          }]);
        } else {
          showGlobalSnackbar({ message: t(messageKey), severity: 'success' });
        }
      } else {
        const { data } = await publicCropAPI.rejectChangeProposal(
          proposal.public_crop,
          proposal.id,
          reviewNote,
          reviewed,
        );
        if (data.rejection_undo?.token) {
          const windowMs = Math.max((data.rejection_undo.window_seconds ?? 12) * 1000, 1000);
          setPendingDecisionUndos((previous) => [...previous, {
            target: 'contribution',
            kind: 'reject',
            publicCropId: proposal.public_crop,
            proposalId: proposal.id,
            token: data.rejection_undo!.token,
            messageKey: 'library.moderation.contributions.rejectSuccess',
            deadlineMs: computeUndoDeadlineMs(windowMs),
            retryNonce: 0,
            autoHideDurationMs: Math.min(DELETE_UNDO_DURATION_MS, windowMs),
            updatedAt: data.updated_at,
            revision: data.revision,
          }]);
        } else {
          showGlobalSnackbar({
            message: t('library.moderation.contributions.rejectSuccess'),
            severity: 'success',
          });
        }
      }
      applyContributionDecision([proposal.id], action === 'approve' ? 'approved' : 'rejected');
      refreshAfterDecision();
      return true;
    } catch (error) {
      const code = (error as { response?: { data?: { code?: string } } }).response?.data?.code;
      const staleRestore = proposal.restore_version != null && code === 'stale_public_crop_version';
      const message = staleRestore
        ? 'library.moderation.contributions.restoreStale'
        : PROPOSAL_REVIEW_ERROR_MESSAGES[code ?? ''] ?? 'library.moderation.actionError';
      showGlobalSnackbar({ message: t(message), severity: 'error' });
      // The queue shows the state the next review has to confirm.
      if (PROPOSAL_REVIEW_RELOAD_CODES.has(code ?? '')) {
        await loadQueues();
        return false;
      }
      return true;
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [applyContributionDecision, captureDecisionFocus, loadQueues, refreshAfterDecision, t]);

  const dismissPendingDecisionUndo = (token: string): void => {
    setPendingDecisionUndos((previous) => previous.filter((item) => item.token !== token));
  };

  const undoDecisionProposal = async (
    pending: (typeof pendingDecisionUndos)[number],
  ): Promise<void> => {
    if (busyAction !== null) return;
    if (pending.target === 'species') {
      const restoreFocus = captureDecisionFocus('species', `species:${pending.speciesId}`);
      setBusyAction(`species-${pending.speciesId}-undo-reject`);
      try {
        await cropSpeciesAPI.undoReject(pending.speciesId, { undo_token: pending.token });
        dismissPendingDecisionUndo(pending.token);
        showGlobalSnackbar({
          message: t('library.moderation.species.undoRejectSuccess'),
          severity: 'success',
        });
        await loadQueues();
      } catch (undoError) {
        const code = extractApiErrorCode(undoError)
          ?? (undoError as { response?: { data?: { code?: string } } }).response?.data?.code;
        const isTerminal = code === 'rejection_undo_conflict' || code === 'rejection_undo_expired';
        if (isTerminal) {
          dismissPendingDecisionUndo(pending.token);
        } else {
          const remainingMs = remainingUndoMs(pending.deadlineMs);
          if (remainingMs <= 0) {
            dismissPendingDecisionUndo(pending.token);
          } else {
            setPendingDecisionUndos((previous) => previous.map((item) => (
              item.token === pending.token
                ? { ...item, retryNonce: item.retryNonce + 1, autoHideDurationMs: Math.max(remainingMs, 1000) }
                : item
            )));
          }
        }
        const messageKey = code === 'rejection_undo_conflict'
          ? 'library.moderation.species.undoRejectConflict'
          : code === 'rejection_undo_expired'
            ? 'library.moderation.species.undoRejectExpired'
            : 'library.moderation.species.undoRejectError';
        showGlobalSnackbar({ message: t(messageKey), severity: 'error' });
        if (isTerminal) {
          await loadQueues();
        }
      } finally {
        setBusyAction(null);
        restoreFocus();
      }
      return;
    }

    const isApprove = pending.kind === 'approve';
    const restoreFocus = captureDecisionFocus('contributions', `proposal:${pending.proposalId}`);
    setBusyAction(`proposal-${pending.proposalId}-undo-${pending.kind}`);
    try {
      const payload = {
        undo_token: pending.token,
        ...(pending.updatedAt ? { expected_proposal_updated_at: pending.updatedAt } : {}),
        ...(pending.revision !== undefined ? { expected_proposal_revision: pending.revision } : {}),
      };
      if (isApprove) {
        await publicCropAPI.undoApproveChangeProposal(pending.publicCropId, pending.proposalId, payload);
      } else {
        await publicCropAPI.undoRejectChangeProposal(pending.publicCropId, pending.proposalId, payload);
      }
      dismissPendingDecisionUndo(pending.token);
      showGlobalSnackbar({
        message: t(isApprove
          ? 'library.moderation.contributions.undoApproveSuccess'
          : 'library.moderation.contributions.undoRejectSuccess'),
        severity: 'success',
      });
      setContributionRefreshToken((value) => value + 1);
      await loadQueues();
    } catch (undoError) {
      const code = extractApiErrorCode(undoError)
        ?? (undoError as { response?: { data?: { code?: string } } }).response?.data?.code;
      const isTerminal = isApprove
        ? (code === 'approval_undo_conflict' || code === 'approval_undo_expired' || code === 'session_required')
        : (code === 'rejection_undo_conflict' || code === 'rejection_undo_expired');
      if (isTerminal) {
        dismissPendingDecisionUndo(pending.token);
      } else {
        // Keep retryable failures actionable through the remaining server undo window.
        const remainingMs = remainingUndoMs(pending.deadlineMs);
        if (remainingMs <= 0) {
          dismissPendingDecisionUndo(pending.token);
        } else {
          setPendingDecisionUndos((previous) => previous.map((item) => (
            item.token === pending.token
              ? { ...item, retryNonce: item.retryNonce + 1, autoHideDurationMs: Math.max(remainingMs, 1000) }
              : item
          )));
        }
      }
      const messageKey = isApprove
        ? (code === 'approval_undo_conflict'
          ? 'library.moderation.contributions.undoApproveConflict'
          : code === 'approval_undo_expired'
            ? 'library.moderation.contributions.undoApproveExpired'
            : code === 'session_required'
              ? 'library.moderation.contributions.undoApproveSessionRequired'
              : 'library.moderation.contributions.undoApproveError')
        : (code === 'rejection_undo_conflict'
          ? 'library.moderation.contributions.undoRejectConflict'
          : code === 'rejection_undo_expired'
            ? 'library.moderation.contributions.undoRejectExpired'
            : 'library.moderation.contributions.undoRejectError');
      showGlobalSnackbar({ message: t(messageKey), severity: 'error' });
      if (isTerminal) {
        await loadQueues();
      }
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  };

  const reopenRejectedProposal = useCallback(async (proposal: PublicCropChangeProposal): Promise<boolean> => {
    if (busyAction !== null) return false;
    const restoreFocus = captureDecisionFocus('contributions', `proposal:${proposal.id}`);
    setBusyAction(`proposal-${proposal.id}-reopen`);
    try {
      await publicCropAPI.reopenChangeProposal(
        proposal.public_crop,
        proposal.id,
        {
          ...(proposal.updated_at ? { expected_proposal_updated_at: proposal.updated_at } : {}),
          ...(proposal.revision !== undefined ? { expected_proposal_revision: proposal.revision } : {}),
        },
      );
      setPendingDecisionUndos((previous) => previous.filter(
        (item) => item.target !== 'contribution' || item.proposalId !== proposal.id,
      ));
      showGlobalSnackbar({
        message: t('library.moderation.contributions.reopenSuccess'),
        severity: 'success',
      });
      applyContributionDecision([proposal.id], 'pending');
      refreshAfterDecision();
      return true;
    } catch (reopenError) {
      const code = extractApiErrorCode(reopenError)
        ?? (reopenError as { response?: { data?: { code?: string } } }).response?.data?.code;
      const isConflict = code === 'reopen_not_rejected' || code === 'proposal_reopen_conflict';
      showGlobalSnackbar({
        message: t(isConflict
          ? 'library.moderation.contributions.reopenConflict'
          : 'library.moderation.contributions.reopenError'),
        severity: 'error',
      });
      if (isConflict) {
        await loadQueues();
      }
      return false;
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [applyContributionDecision, busyAction, captureDecisionFocus, loadQueues, refreshAfterDecision, t]);

  const loadBulkPreview = useCallback(
    async (proposalIds: number[]): Promise<PublicCropBulkApprovalPreview> => (
      (await publicCropAPI.bulkChangeProposalReview(proposalIds)).data
    ),
    [],
  );

  const approvedProposalIds = useCallback((result: PublicCropBulkApprovalResult): number[] => (
    result.results.filter((item) => item.outcome === 'approved').map((item) => item.proposal)
  ), []);

  /** Approves the reviewed selection; the result dialog stays open above the updated rows. */
  const bulkApproveChangeProposals = useCallback(async (
    items: PublicCropBulkApprovalItem[],
  ): Promise<PublicCropBulkApprovalResult> => {
    const restoreFocus = captureDecisionFocus('contributions', `proposal:${items[0]?.proposal}`);
    setBusyAction('proposal-bulk-approve');
    try {
      const { data } = await publicCropAPI.bulkApproveChangeProposals(items);
      applyContributionDecision(approvedProposalIds(data), 'approved');
      refreshAfterDecision();
      return data;
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [applyContributionDecision, approvedProposalIds, captureDecisionFocus, refreshAfterDecision]);

  /**
   * One batch of a package's "Confirm all" (#2931). The last batch closes the
   * package, so the token's next change starts a new one; the queues refresh
   * only then. The open dialog keeps its own copy of the package.
   */
  const confirmChangePackage = useCallback(async (
    changePackage: PublicCropChangePackage,
    items: PublicCropBulkApprovalItem[],
    last: boolean,
  ): Promise<PublicCropBulkApprovalResult> => {
    const restoreFocus = captureDecisionFocus('contributions', `package:${changePackage.id}`);
    setBusyAction('proposal-bulk-approve');
    try {
      const { data } = await publicCropAPI.bulkApproveChangeProposals(
        items, last ? changePackage.id : undefined,
      ).catch(async (error: unknown) => {
        // Earlier batches may already be live: show the package as it is now.
        await loadChangePackages().catch(() => undefined);
        throw error;
      });
      removePackagedChanges(approvedProposalIds(data));
      if (last) refreshAfterDecision();
      return data;
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [approvedProposalIds, captureDecisionFocus, loadChangePackages, refreshAfterDecision, removePackagedChanges]);

  const discardChangePackage = useCallback(async (changePackage: PublicCropChangePackage): Promise<void> => {
    const restoreFocus = captureDecisionFocus('contributions', `package:${changePackage.id}`);
    setBusyAction(`package-${changePackage.id}-discard`);
    try {
      const { data } = await publicCropAPI.discardChangePackage(changePackage.id);
      showGlobalSnackbar({
        message: t('library.moderation.contributions.packages.discardSuccess', { count: data.withdrawn }),
        severity: 'success',
      });
      setChangePackages((previous) => previous.filter((item) => item.id !== changePackage.id));
      refreshAfterDecision();
    } catch {
      showGlobalSnackbar({
        message: t('library.moderation.contributions.packages.discardError'),
        severity: 'error',
      });
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [captureDecisionFocus, refreshAfterDecision, t]);

  const mergeChangeProposal = useCallback(async (
    proposal: PublicCropChangeProposal,
    sourceProposalId: number,
  ): Promise<PublicCropChangeProposal | null> => {
    setBusyAction(`proposal-${proposal.id}-merge-${sourceProposalId}`);
    try {
      const { data } = await publicCropAPI.mergeChangeProposal(
        proposal.public_crop,
        proposal.id,
        sourceProposalId,
        reviewedProposalState(proposal, null),
      );
      showGlobalSnackbar({
        message: t('library.moderation.contributions.mergeCandidates.mergeSuccess'),
        severity: 'success',
      });
      // The source is gone; the merged contribution takes its new state.
      setChangeProposals((previous) => previous
        .filter((item) => item.id !== sourceProposalId)
        .map((item) => (item.id === proposal.id ? { ...item, ...data } : item)));
      removePackagedChanges([sourceProposalId]);
      refreshAfterDecision();
      return data;
    } catch (mergeError) {
      const code = extractApiErrorCode(mergeError)
        ?? (mergeError as { response?: { data?: { code?: string } } }).response?.data?.code;
      const isConflict = code === 'proposal_merge_conflict'
        || code === 'proposal_review_stale'
        || code === 'proposal_not_pending';
      const messageKey = code === 'proposal_review_stale'
        ? 'library.moderation.contributions.reviewStale'
        : isConflict
          ? 'library.moderation.contributions.mergeCandidates.mergeConflict'
          : 'library.moderation.contributions.mergeCandidates.mergeError';
      showGlobalSnackbar({
        message: t(messageKey),
        severity: 'error',
      });
      if (isConflict) {
        await loadQueues();
      }
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [loadQueues, refreshAfterDecision, removePackagedChanges, t]);

  const restoreCrop = useCallback(async (crop: PublicCrop): Promise<void> => {
    const name = getPublicCropTitle(crop, uiLanguage, t('library.translation.missingName'));
    const restoreFocus = captureDecisionFocus('removed', `crop:${crop.id}`);
    setBusyAction(`removed-${crop.id}-restore`);
    try {
      await publicCropAPI.restore(crop.id);
      showGlobalSnackbar({ message: t('library.moderation.removed.restoreSuccess', { name }), severity: 'success' });
      setRemovedCrops((previous) => previous.filter((item) => item.id !== crop.id));
      refreshAfterDecision();
    } catch (error) {
      showGlobalSnackbar({ message: t(publicCropRestoreErrorKey(error)), severity: 'error' });
    } finally {
      setBusyAction(null);
      restoreFocus();
    }
  }, [captureDecisionFocus, refreshAfterDecision, t, uiLanguage]);

  const handleRestoreCrop = useCallback((crop: PublicCrop): void => {
    void restoreCrop(crop);
  }, [restoreCrop]);

  const handleStatusViewChange = useCallback((nextStatus: ChangeProposalQueueStatusView): void => {
    void handleProposalStatusChange(nextStatus);
  }, [handleProposalStatusChange]);

  const handleMessagesChanged = useCallback((): void => {
    void refreshProposalsQuietly();
    void loadContributionCounts();
  }, [loadContributionCounts, refreshProposalsQuietly]);

  const handleInternalNotesChanged = useCallback((): void => {
    void refreshProposalsQuietly();
  }, [refreshProposalsQuietly]);

  const handlePlantHealthChanged = useCallback((): void => {
    void loadPlantHealthProposalCount();
  }, [loadPlantHealthProposalCount]);

  const handleContributionChanged = useCallback((): void => {
    setContributionRefreshToken((value) => value + 1);
  }, []);

  const handleLiveFeedFirstLoad = useCallback((): void => {
    setLiveFeedLoaded(true);
  }, []);

  const closeSpeciesEditor = (): void => setEditedSpeciesId(null);

  const handleSpeciesSaved = (species: CropSpecies): void => {
    setAliasSpecies((previous) => previous.map((item) => (item.id === species.id ? species : item)));
  };

  if (!canModerate) {
    return (
      <PageContainer mobileInset>
        <Alert severity="warning">{t('library.moderation.forbidden')}</Alert>
      </PageContainer>
    );
  }

  const tabLabel: Record<ModerationTab, string> = {
    contributions: t('library.moderation.tabs.contributions'),
    species: t('library.moderation.tabs.species'),
    'plant-health': t('library.moderation.tabs.plantHealth'),
    published: contributorTrustEnabled
      ? t('library.moderation.tabs.published')
      : t('library.moderation.tabs.removed'),
    contributors: t('library.moderation.tabs.contributors'),
  };
  const tabCount: Partial<Record<ModerationTab, number>> = {
    contributions: openContributionCount,
    species: speciesProposalCount,
    'plant-health': plantHealthProposalCount,
    contributors: moderatorRequestCount,
  };
  const tabs: ModerationTabDefinition[] = availableTabs.map((value) => ({
    value, label: tabLabel[value], count: tabCount[value],
  }));

  return (
    <PageContainer variant="wide" mobileInset>
      <Stack spacing={2.5} useFlexGap>
        {error ? <Alert severity="error">{error}</Alert> : null}
        {loading ? (
          <Box sx={{ minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <CircularProgress />
          </Box>
        ) : (
          <>
            <ModerationTabBar tabs={tabs} value={activeTab} onChange={selectTab} />

            <ModerationTabPanel tab="contributions" value={activeTab}>
              <ChangeProposalQueue
                proposals={changeProposals}
                loading={proposalsLoading}
                busyAction={busyAction}
                formatDate={formatDate}
                loadReview={loadProposalReview}
                onReview={reviewChangeProposal}
                statusView={proposalStatusView}
                onStatusViewChange={handleStatusViewChange}
                newRepliesCount={newRepliesCount}
                onReopen={reopenRejectedProposal}
                onMerge={mergeChangeProposal}
                loadBulkPreview={loadBulkPreview}
                onBulkApprove={bulkApproveChangeProposals}
                onManageContributor={contributorTrustEnabled ? openTrustDialog : undefined}
                showRoutingDetails={contributorTrustEnabled}
                onReviewDialogOpenChange={handleReviewDialogOpenChange}
                onMessagesChanged={handleMessagesChanged}
                onInternalNotesChanged={handleInternalNotesChanged}
                requestedReview={requestedReview}
                refreshToken={contributionRefreshToken}
                aiSuggestionEvaluation={aiSuggestionEvaluation}
                packages={changePackages}
                onConfirmPackage={confirmChangePackage}
                onDiscardPackage={discardChangePackage}
              />
            </ModerationTabPanel>

            <ModerationTabPanel tab="species" value={activeTab}>
              <SpeciesProposalsPanel
                speciesProposals={sortedSpeciesProposals}
                sort={speciesSort}
                onSortChange={setSpeciesSort}
                selectedSpeciesIds={selectedSpeciesIds}
                busyAction={busyAction}
                onToggleSelection={toggleSpeciesSelection}
                onToggleAllSelection={toggleAllSpeciesSelection}
                onOpenBulkApproval={openBulkApproval}
                onOpenApproval={openSpeciesApproval}
                onReject={handleRejectSpecies}
              />

              <SpeciesAliasesPanel
                canModerate={canModerate}
                aliasSpecies={aliasSpecies}
                busyAction={busyAction}
                onAliasSpeciesLoaded={setAliasSpecies}
                onEditSpecies={setEditedSpeciesId}
              />

              {/* Split, merge or swap crop species with a reviewed, revertible entry mapping (#2762). */}
              <CropSpeciesChangesPanel formatDate={formatDate} />
            </ModerationTabPanel>

            <ModerationTabPanel tab="plant-health" value={activeTab}>
              <PlantHealthCataloguePanel onChanged={handlePlantHealthChanged} />
            </ModerationTabPanel>

            <ModerationTabPanel tab="published" value={activeTab}>
              {/* Contributions published without review (#2419); "seen" is not a review.
                  Absent until the server activates contributor trust. */}
              {contributorTrustEnabled ? (
                <LiveContributionsPanel
                  formatDate={formatDate}
                  onManageContributor={openTrustDialog}
                  onChanged={handleContributionChanged}
                  refreshToken={contributionRefreshToken}
                  onFirstLoad={handleLiveFeedFirstLoad}
                />
              ) : null}

              {!contributorTrustEnabled || liveFeedLoaded ? (
                <RemovedCropsPanel
                  removedCrops={removedCrops}
                  locale={locale}
                  busyAction={busyAction}
                  formatDate={formatDate}
                  onRestore={handleRestoreCrop}
                />
              ) : null}
            </ModerationTabPanel>

            {showContributorsTab ? (
              <ModerationTabPanel tab="contributors" value={activeTab}>
                {canManageRequests ? (
                  <ModeratorRequestsPanel
                    moderatorRequests={moderatorRequests}
                    locale={locale}
                    busyAction={busyAction}
                    formatDate={formatDate}
                    onReview={handleReviewModeratorRequest}
                  />
                ) : null}

                {canManageRequests ? (
                  <ModeratorsCard formatDate={formatDate} refreshToken={contributionRefreshToken} />
                ) : (
                  <ModerationTeamCard refreshToken={contributionRefreshToken} />
                )}

                {contributorTrustEnabled ? (
                  <ContributionPolicyPanel
                    formatDate={formatDate}
                    onManageContributor={openTrustDialog}
                    refreshToken={contributionRefreshToken}
                  />
                ) : null}
              </ModerationTabPanel>
            ) : null}
          </>
        )}
      </Stack>
      <ConfirmationDialog
        open={bulkApprovalOpen}
        title={t('library.moderation.species.bulkConfirmTitle')}
        message={(
          <>
            {t('library.moderation.species.bulkConfirmMessage', { count: selectedSpeciesProposals.length })}
            <Box component="ul" sx={{ mt: 1, mb: 0, pl: 3, maxHeight: 280, overflowY: 'auto' }}>
              {selectedSpeciesProposals.map((proposal) => (
                <li key={proposal.id}>{proposal.name}</li>
              ))}
            </Box>
          </>
        )}
        messageTypographyProps={{ component: 'div' }}
        cancelLabel={t('library.moderation.cancel')}
        confirmLabel={t('library.moderation.approve')}
        onCancel={() => setBulkApprovalOpen(false)}
        onConfirm={() => void approveSelectedSpecies()}
        maxWidth="sm"
        fullWidth
      />
      <ConfirmationDialog
        open={pendingSpeciesRejection !== null}
        title={t('library.moderation.species.rejectConfirmTitle')}
        message={t('library.moderation.species.rejectConfirmMessage', {
          name: pendingSpeciesRejection?.proposal.name ?? '',
          count: pendingSpeciesRejection?.entryCount ?? 0,
        })}
        cancelLabel={t('library.moderation.cancel')}
        confirmLabel={t('library.moderation.reject')}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
        onCancel={() => closeSpeciesRejection(false)}
        onConfirm={() => closeSpeciesRejection(true)}
      />
      <Dialog
        open={Boolean(approvalProposal)}
        onClose={closeSpeciesApproval}
        maxWidth="md"
        fullWidth
        slotProps={{ paper: approvalFormProps }}
      >
        <DialogTitle>{t('library.moderation.species.approveDialogTitle')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <Typography variant="body2" color="text.secondary">
              {t('library.moderation.species.approveDialogIntro', { name: approvalProposal?.name ?? '' })}
            </Typography>
            <TextField
              label={t('library.moderation.species.scientificNameLabel')}
              value={approvalScientificName}
              onChange={(event) => {
                setApprovalScientificName(event.target.value);
                setSharedScientificNameConflict(null);
                setSharedScientificNameReview(null);
              }}
              disabled={busyAction !== null}
              helperText={approvalProposal?.family
                ? t('library.moderation.species.scientificNameFamily', { family: approvalProposal.family })
                : undefined}
              slotProps={{ htmlInput: { maxLength: 200, lang: 'la' } }}
              fullWidth
            />
            {sharedScientificNameConflict ? (
              <SharedScientificNameWarning
                signals={sharedScientificNameConflict.duplicate_signals}
                species={sharedScientificNameConflict.species}
                alertRef={sharedScientificNameAlertRef}
              />
            ) : sharedScientificNameReview ? (
              <SharedScientificNameInfo review={sharedScientificNameReview} />
            ) : null}
            <SpeciesEppoFields
              eppoCode={approvalEppoCode}
              onEppoCodeChange={setApprovalEppoCode}
              invalid={Boolean(approvalFields.messageFor('eppo'))}
              inputRef={approvalFields.inputRefFor('eppo')}
              disabled={busyAction !== null}
            />
            <SpeciesApprovalFields
              translations={approvalTranslations}
              onChange={changeApprovalTranslation}
              disabled={busyAction !== null}
              nameInputRefFor={approvalFields.inputRefFor}
              nameErrors={mapRequiredSpeciesLanguages(approvalFields.messageFor)}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={closeSpeciesApproval} variant="outlined">{t('library.moderation.cancel')}</Button>
          <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
            <Button type="submit" variant="contained" disabled={busyAction !== null}>
              {busyAction === `species-${approvalProposal?.id}-approve`
                ? t('library.moderation.saving')
                : sharedScientificNameConflict
                  ? t('library.moderation.species.approveAnyway')
                  : t('library.moderation.approve')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Dialog>
      <CropSpeciesEditDialog
        speciesId={editedSpeciesId}
        onClose={closeSpeciesEditor}
        onSaved={handleSpeciesSaved}
      />
      {contributorTrustEnabled && trustUserId !== null ? (
        <ContributorTrustDialog
          userId={trustUserId}
          formatDate={formatDate}
          onClose={closeTrustDialog}
          onChanged={() => setContributionRefreshToken((value) => value + 1)}
        />
      ) : null}
      {pendingDecisionUndos.map((pending, index) => {
        const isSpecies = pending.target === 'species';
        const isApprove = !isSpecies && pending.kind === 'approve';
        const isUndoingThis = isSpecies
          ? busyAction === `species-${pending.speciesId}-undo-reject`
          : busyAction === `proposal-${pending.proposalId}-undo-${pending.kind}`;
        const undoLabelKey = isSpecies
          ? 'library.moderation.species.undoReject'
          : isApprove
            ? 'library.moderation.contributions.undoApprove'
            : 'library.moderation.contributions.undoReject';
        const testId = isSpecies
          ? 'species-reject-undo-snackbar'
          : isApprove
            ? 'contribution-approve-undo-snackbar'
            : 'contribution-reject-undo-snackbar';
        return (
          <DeleteUndoSnackbar
            key={`${pending.token}:${pending.retryNonce}`}
            open
            offsetIndex={index}
            autoHideDuration={pending.autoHideDurationMs}
            message={t(pending.messageKey)}
            undoLabel={t(undoLabelKey)}
            testId={testId}
            disabled={busyAction !== null}
            anchorOrigin={reviewDialogOpen
              ? { vertical: 'top', horizontal: 'center' }
              : { vertical: 'bottom', horizontal: 'center' }}
            onClose={() => {
              if (!isUndoingThis) {
                dismissPendingDecisionUndo(pending.token);
              }
            }}
            onUndo={() => { void undoDecisionProposal(pending); }}
          />
        );
      })}
    </PageContainer>
  );
}
