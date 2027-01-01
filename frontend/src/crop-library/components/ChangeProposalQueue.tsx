import { memo, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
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
  Divider,
  Link,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
  useTheme,
  type Theme,
} from '@mui/material';
import CheckOutlinedIcon from '@mui/icons-material/CheckOutlined';
import CloseOutlinedIcon from '@mui/icons-material/CloseOutlined';
import MergeTypeOutlinedIcon from '@mui/icons-material/MergeTypeOutlined';
import ManageAccountsOutlinedIcon from '@mui/icons-material/ManageAccountsOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import RateReviewOutlinedIcon from '@mui/icons-material/RateReviewOutlined';
import ReplayOutlinedIcon from '@mui/icons-material/ReplayOutlined';
import type {
  ContributionMessageState,
  CropLibraryContributionRouteReason,
  ModeratorMessageThread,
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreview,
  PublicCropBulkApprovalResult,
  PublicCropChangePackage,
  PublicCropChangeProposal,
  PublicCropFieldProvenanceUpdate,
  PublicCropModerationSuggestion,
  PublicCropModerationSuggestionEvaluation,
  PublicCropProposalGroupDecision,
  PublicCropProposalMergeCandidate,
  PublicCropProposalReview,
  PublicCropTypeNameSpecies,
} from '../../api/types';
import { AuthContext } from '../../auth/authContextShared';
import { AppTooltip } from '../../components/AppTooltip';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { PublicCropNameHintList } from './PublicCropNameHintList';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { FALLBACK_LANGUAGE, getLanguageDisplayName, normalizeLanguageTag } from '../../i18n/languages';
import type { TFunction } from 'i18next';
import { formatHistoryChangeValue, getCropFieldLabel } from '../../pages/cropsHistoryUtils';
import {
  allRejectableGroupsRejected,
  approvalBlocker,
  groupDecisionsPayload,
  hasRejectedGroup,
  initialGroupDecisions,
  isResolvableConflict,
  suggestedGroupDecisions,
  type GroupDecisionDrafts,
} from '../changeProposalReview';
import ModerationSuggestionPanel, { ModerationSuggestionChip } from './ModerationSuggestionPanel';
import ChangeProposalGroupReview from './ChangeProposalGroupReview';
import ChangeProposalBulkApprovalDialog from './ChangeProposalBulkApprovalDialog';
import ChangePackageList from './ChangePackageList';
import SpeciesCorrectionSummary from './SpeciesCorrectionSummary';
import ChangeProposalQueueToolbar from './ChangeProposalQueueToolbar';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import ContributionDecisionSummary from './ContributionDecisionSummary';
import ContributionInternalNotes from './ContributionInternalNotes';
import ContributionMessageThread from './ContributionMessageThread';
import DiscardChangesConfirmation from './DiscardChangesConfirmation';
import ModerationSortSelect from './ModerationSortSelect';
import SortableTableCell from './SortableTableCell';
import { dateSortValue, isSameSort, sortRows, useStoredTableSort, type SortValue, type TableSort } from '../moderationSort';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import { contributionStatusColor } from './contributionStatus';
import {
  EMPTY_QUEUE_FILTERS,
  filterQueue,
  keepChosenOptions,
  queueFilterOptions,
  type QueueFilters,
} from '../changeProposalBulk';
import {
  buildGroupProvenancePayload,
  type GroupProvenanceDrafts,
} from '../provenanceGroups';
import { summarizeProposedProvenance } from '../contributorSources';
import { MODERATOR_REVIEW_REASONS, extractRoutingReasons } from '../routingReasons';
import { formatModeratedContributorLabel } from '../moderatedContributorLabel';
import { useMeasurements } from '../../hooks/useMeasurements';

/**
 * Approval metadata for new publications and version restores. These keys
 * describe how to apply the proposal and stay out of the moderator's diff.
 */
const INTERNAL_PROPOSED_DATA_PREFIX = '_';

/** The backend's bound for the moderator's note to the contributor (#2422). */
const REVIEW_NOTE_MAX_LENGTH = 2000;

/** What the moderator decided on beyond approve or reject (#2415, #2418). */
export interface ChangeProposalReviewDetails {
  /** The field-group review the moderator saw, or `null` when it could not be loaded. */
  review: PublicCropProposalReview | null;
  /** Set when some groups were rejected; otherwise the whole proposal is decided. */
  groupDecisions?: PublicCropProposalGroupDecision[];
  /** Optional per-group provenance updates set by the moderator during approval (#2418). */
  groupProvenance?: Record<string, PublicCropFieldProvenanceUpdate>;
  /** `submitted_at` of the AI suggestion shown in the dialog, if one was shown (#2751). */
  aiSuggestionSubmittedAt?: string;
}

export type ChangeProposalQueueStatusView = 'pending' | 'rejected' | 'new_replies';

const SORT_COLUMNS = ['entry', 'kind', 'proposer', 'date'] as const;
type SortColumn = typeof SORT_COLUMNS[number];

/** Each view's order as the server delivers it (#3223). */
const DEFAULT_SORTS: Record<ChangeProposalQueueStatusView, TableSort<SortColumn>> = {
  pending: { column: 'date', direction: 'asc' },
  rejected: { column: 'date', direction: 'desc' },
  new_replies: { column: 'date', direction: 'asc' },
};

// Long words and chips wrap on phones instead of pushing the row's action out of the list (#3460).
const entryCellSx = (theme: Theme) => ({
  [theme.breakpoints.down('sm')]: {
    overflowWrap: 'anywhere',
    '& .MuiChip-root': { height: 'auto', minHeight: 24 },
    '& .MuiChip-label': { whiteSpace: 'normal', py: 0.25 },
  },
});

const entryLabel = (proposal: PublicCropChangeProposal): string => (
  proposal.public_crop_label || String(proposal.public_crop)
);

/** The date the view's date column shows. */
const shownDate = (
  proposal: PublicCropChangeProposal,
  statusView: ChangeProposalQueueStatusView,
): string | null | undefined => {
  if (statusView === 'rejected') return proposal.reviewed_at ?? proposal.updated_at;
  if (statusView === 'new_replies') return proposal.reply_waiting_since ?? proposal.updated_at;
  return proposal.created_at;
};

/** Thread states a queue row calls out; a handled reply needs nothing (#2753). */
const SHOWN_MESSAGE_STATES: ReadonlySet<ContributionMessageState> = new Set(['question_open', 'reply_received']);

export interface ChangeProposalQueueProps {
  proposals: PublicCropChangeProposal[];
  loading: boolean;
  busyAction: string | null;
  formatDate: (value?: string | null) => string;
  loadReview: (proposal: PublicCropChangeProposal) => Promise<PublicCropProposalReview>;
  /** Resolves `false` when the state changed: the dialog stays and reloads the review (#2936). */
  onReview: (
    proposal: PublicCropChangeProposal,
    action: 'approve' | 'reject',
    reviewNote: string,
    details: ChangeProposalReviewDetails,
  ) => Promise<boolean | 'failed' | void>;
  /** Active queue status tab; defaults to `pending` (#2603). */
  statusView?: ChangeProposalQueueStatusView;
  onStatusViewChange?: (status: ChangeProposalQueueStatusView) => void;
  /** Number of rows in the "New replies" view; omitted when zero (#3359). */
  newRepliesCount?: number;
  /** Reopens a rejected proposal back to pending (#2603). */
  onReopen?: (proposal: PublicCropChangeProposal) => Promise<boolean | void>;
  onMerge?: (
    proposal: PublicCropChangeProposal,
    sourceProposalId: number,
  ) => Promise<PublicCropChangeProposal | null>;
  /** With `onBulkApprove`, lets a moderator select and approve several proposals (#2394). */
  loadBulkPreview?: (proposalIds: number[]) => Promise<PublicCropBulkApprovalPreview>;
  onBulkApprove?: (items: PublicCropBulkApprovalItem[]) => Promise<PublicCropBulkApprovalResult>;
  /** Opens the contributor's trust controls (#2419). */
  onManageContributor?: (userId: number) => void;
  /** Explains the policy's review reasons and the published half (#2419, only once active). */
  showRoutingDetails?: boolean;
  /** Reports whether the review dialog is open so overlapping snackbars stay clear of its actions (#2380). */
  onReviewDialogOpenChange?: (open: boolean) => void;
  /** A message was sent or a reply marked as done in the review dialog (#2753). */
  onMessagesChanged?: (thread: ModeratorMessageThread) => void;
  /** An internal moderator note was saved or deleted in the review dialog (#3166). */
  onInternalNotesChanged?: (count: number) => void;
  /** Changes after a decision; an open bulk preview then reloads (#2936). */
  refreshToken?: number;
  /**
   * Opens this contribution's dialog, e.g. from a reply notification (#2753);
   * the parent clears it once `onReviewDialogOpenChange` reports the dialog open.
   */
  requestedReview?: PublicCropChangeProposal | null;
  /** How moderators decided on AI suggestions lately, shown in the pending view (#2751). */
  aiSuggestionEvaluation?: PublicCropModerationSuggestionEvaluation | null;
  /** Packages of changes moderators' tokens prepared, above the pending rows (#2931). */
  packages?: PublicCropChangePackage[];
  /** One batch of a package's "Confirm all"; `last` closes the package. */
  onConfirmPackage?: (
    changePackage: PublicCropChangePackage,
    items: PublicCropBulkApprovalItem[],
    last: boolean,
  ) => Promise<PublicCropBulkApprovalResult>;
  /** The preparer discards the remaining changes of a package. */
  onDiscardPackage?: (changePackage: PublicCropChangePackage) => Promise<void>;
}

/** Whether a fresh review still shows exactly the state and suggestion the dialog shows (#2751). */
function sameReviewedState(shown: PublicCropProposalReview, fresh: PublicCropProposalReview): boolean {
  return fresh.proposal_revision === shown.proposal_revision
    && fresh.current_version === shown.current_version
    && fresh.proposal_updated_at === shown.proposal_updated_at;
}

/** Why the policy queued a proposal instead of publishing it, once per reason. */
/** The species name in the UI language, as the publish dialog shows it; empty without a type-name match. */
function typeNameSpeciesName(species: PublicCropTypeNameSpecies | null | undefined, languageCode: string): string {
  return species ? species.translations[languageCode] || species.name : '';
}

function proposalReviewReasons(proposal: PublicCropChangeProposal): CropLibraryContributionRouteReason[] {
  return extractRoutingReasons(proposal.routing, MODERATOR_REVIEW_REASONS, 'review');
}

/** Why a review cannot be approved, or what to watch for, as the dialog states it. */
const REVIEW_STATUS_MESSAGES: Partial<Record<PublicCropProposalReview['status'], string>> = {
  conflict: 'library.moderation.contributions.groups.conflictIntroRejectOnly',
  invalid: 'library.moderation.contributions.groups.invalid',
  dependency_pending: 'library.moderation.contributions.groups.dependencyPending',
  parent_changed: 'library.moderation.contributions.groups.parentChanged',
  not_pending: 'library.moderation.contributions.groups.notPending',
};

/** What a moderator can decide from the review dialog. */
type Decision = 'approve' | 'reject' | 'reopen';

function OriginChips({ proposal, t }: { proposal: PublicCropChangeProposal; t: TFunction<'crops'> }) {
  const revision = proposal.revision ?? 1;
  const sourceCount = summarizeProposedProvenance(proposal.proposed_provenance).length;
  if (!proposal.origin_api && !proposal.origin_declared_agent && revision <= 1 && sourceCount === 0) return null;
  return (
    <>
      {sourceCount > 0 ? (
        <Chip
          size="small"
          variant="outlined"
          icon={<MenuBookOutlinedIcon />}
          data-testid={`proposal-sources-chip-${proposal.id}`}
          label={t('library.provenance.contributor.queueBadge', { count: sourceCount })}
        />
      ) : null}
      {revision > 1 ? (
        <Chip
          size="small"
          variant="outlined"
          color="info"
          label={t('library.moderation.contributions.revisionChip', { revision })}
        />
      ) : null}
      {proposal.origin_api ? (
        <Chip size="small" variant="outlined" label={t('library.moderation.contributions.origin.api')} />
      ) : null}
      {proposal.origin_declared_agent ? (
        <AppTooltip title={t('library.moderation.contributions.origin.agentTooltip')}>
          <Chip size="small" variant="outlined" label={t('library.moderation.contributions.origin.agent')} />
        </AppTooltip>
      ) : null}
    </>
  );
}

function ChangeProposalQueue({
  proposals,
  loading,
  busyAction,
  formatDate,
  loadReview,
  onReview,
  statusView = 'pending',
  onStatusViewChange,
  newRepliesCount = 0,
  onReopen,
  onMerge,
  loadBulkPreview,
  onBulkApprove,
  onManageContributor,
  showRoutingDetails = false,
  onReviewDialogOpenChange,
  onMessagesChanged,
  onInternalNotesChanged,
  refreshToken = 0,
  requestedReview = null,
  aiSuggestionEvaluation = null,
  packages = [],
  onConfirmPackage,
  onDiscardPackage,
}: ChangeProposalQueueProps) {
  const { t, i18n } = useTranslation('crops');
  const measurements = useMeasurements();
  const auth = useContext(AuthContext);
  const moderatorSenderName = auth?.user?.public_display_name?.trim() || t('library.contributionMessages.moderators');
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  // Below `md` the table hides sortable columns, so the filters offer the order too.
  const isNarrow = useMediaQuery(theme.breakpoints.down('md'));
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage);
  const titleId = useId();
  const [reviewing, setReviewing] = useState<PublicCropChangeProposal | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  // The decision that did not reach the server; the dialog stays open with its input (#3510).
  const [failedDecision, setFailedDecision] = useState<'approve' | 'reject' | null>(null);
  const rejectButtonRef = useRef<HTMLButtonElement>(null);
  const approveButtonRef = useRef<HTMLButtonElement>(null);
  const [groupReview, setGroupReview] = useState<PublicCropProposalReview | null>(null);
  const [groupReviewError, setGroupReviewError] = useState(false);
  const [decisions, setDecisions] = useState<GroupDecisionDrafts>({});
  const [provenanceDrafts, setProvenanceDrafts] = useState<GroupProvenanceDrafts>({});
  const [reviewReloadToken, setReviewReloadToken] = useState(0);
  const [suggestionOutdated, setSuggestionOutdated] = useState(false);
  const [appliedSuggestion, setAppliedSuggestion] = useState<{
    recommendation: PublicCropModerationSuggestion['recommendation'];
    noteDraft: string;
  } | null>(null);
  const [suggestionRenewed, setSuggestionRenewed] = useState(false);
  const [suggestionCheckError, setSuggestionCheckError] = useState(false);
  const [pendingOppositeDecision, setPendingOppositeDecision] = useState<'approve' | 'reject' | null>(null);
  const [returnFocusToNote, setReturnFocusToNote] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [messageDraftDirty, setMessageDraftDirty] = useState(false);
  const [internalNoteDraftDirty, setInternalNoteDraftDirty] = useState(false);
  const reviewNoteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null);
  const internalNoteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [textLossDecision, setTextLossDecision] = useState<Decision | null>(null);
  const textLossAfterWarningRef = useRef<Decision | null>(null);
  const [filters, setFilters] = useState<QueueFilters>(EMPTY_QUEUE_FILTERS);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [bulkProposals, setBulkProposals] = useState<PublicCropChangeProposal[] | null>(null);
  const [bulkPackage, setBulkPackage] = useState<PublicCropChangePackage | null>(null);
  const isRejectedView = statusView === 'rejected';
  const isNewRepliesView = statusView === 'new_replies';
  const bulkEnabled = Boolean(loadBulkPreview && onBulkApprove) && statusView === 'pending';
  const shownPackages = statusView === 'pending' && loadBulkPreview && onConfirmPackage ? packages : [];
  const showFilterToolbar = Boolean(loadBulkPreview && onBulkApprove) || (isRejectedView && Boolean(onReopen));
  const [sort, setSort] = useStoredTableSort(
    `contributions.${statusView}`, SORT_COLUMNS, DEFAULT_SORTS[statusView],
  );
  const shown = useMemo(() => {
    const filtered = filterQueue(proposals, filters);
    // The server's own order stays as delivered.
    if (isSameSort(sort, DEFAULT_SORTS[statusView])) return filtered;
    const values: Record<SortColumn, (proposal: PublicCropChangeProposal) => SortValue> = {
      entry: entryLabel,
      kind: (proposal) => t(`library.moderation.contributions.kind.${proposal.kind ?? 'edit'}`),
      proposer: (proposal) => formatModeratedContributorLabel(
        t, proposal.proposed_by_label, proposal.contributor_id,
      ),
      date: (proposal) => dateSortValue(shownDate(proposal, statusView)),
    };
    return sortRows(filtered, values[sort.column], sort.direction, locale);
  }, [proposals, filters, sort, statusView, locale, t]);
  // The chosen crop and contributor labels, kept while no loaded row carries them anymore.
  const [chosenCropLabel, setChosenCropLabel] = useState('');
  const [chosenContributorLabel, setChosenContributorLabel] = useState('');
  const filterOptions = useMemo(
    () => keepChosenOptions(
      queueFilterOptions(
        proposals,
        i18n.resolvedLanguage,
        (proposal) => formatModeratedContributorLabel(t, proposal.proposed_by_label, proposal.contributor_id),
      ),
      filters,
      chosenCropLabel,
      chosenContributorLabel,
    ),
    [proposals, i18n.resolvedLanguage, filters, chosenCropLabel, chosenContributorLabel, t],
  );
  const changeFilters = (next: QueueFilters): void => {
    setChosenCropLabel(filterOptions.crops.find((crop) => crop.key === next.crop)?.label ?? '');
    setChosenContributorLabel(
      filterOptions.contributors.find((contributor) => contributor.key === next.contributor)?.label ?? '',
    );
    setFilters(next);
  };
  // Only shown rows count as selected, so nothing hidden by a filter is approved.
  const selectedShown = shown.filter((proposal) => selectedIds.has(proposal.id));
  const allShownSelected = shown.length > 0 && selectedShown.length === shown.length;
  // On a phone the selection column (or rejected actions) takes the kind column's
  // place; the kind moves under the entry name so actions stay on-screen.
  const kindMovesOnPhone = bulkEnabled || isRejectedView || isNewRepliesView;
  const kindCellSx = kindMovesOnPhone ? { display: { xs: 'none', sm: 'table-cell' } } : undefined;
  // Rejected and, in the "New replies" view, otherwise decided contributions open read-only.
  const isReviewingDecided = reviewing !== null && (isRejectedView || reviewing.status !== 'pending');
  const isDecidedRow = (proposal: PublicCropChangeProposal): boolean => (
    isRejectedView || proposal.status !== 'pending'
  );
  // A suggestion only matters while the contribution waits for a decision (#2751).
  const showsAiSuggestion = (proposal: PublicCropChangeProposal): boolean => (
    statusView === 'pending' && Boolean(proposal.ai_suggestion)
  );
  // Decided contributions never show a suggestion: it only prepares an open decision.
  const shownSuggestion = statusView === 'pending' && reviewing?.status === 'pending'
    ? groupReview?.ai_suggestion ?? null
    : null;

  const handleStatusChange = (
    _event: React.MouseEvent<HTMLElement>,
    nextStatus: ChangeProposalQueueStatusView | null,
  ): void => {
    if (!nextStatus || nextStatus === statusView || busyAction !== null) return;
    setSelectedIds(new Set());
    setFilters(EMPTY_QUEUE_FILTERS);
    finishCloseReview();
    onStatusViewChange?.(nextStatus);
  };

  const toggleSelected = (proposalId: number): void => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(proposalId)) next.delete(proposalId);
      else next.add(proposalId);
      return next;
    });
  };

  const toggleAllShown = (): void => {
    setSelectedIds(allShownSelected ? new Set() : new Set(shown.map((proposal) => proposal.id)));
  };

  // The bulk dialogs count too: their single reviews leave an undo snackbar.
  const dialogOpen = reviewing !== null || bulkProposals !== null || bulkPackage !== null;
  useEffect(() => {
    onReviewDialogOpenChange?.(dialogOpen);
    return () => {
      if (dialogOpen) onReviewDialogOpenChange?.(false);
    };
  }, [dialogOpen, onReviewDialogOpenChange]);

  useEffect(() => {
    if (!reviewing || isReviewingDecided) return undefined;
    let cancelled = false;
    loadReview(reviewing)
      .then((review) => {
        if (cancelled) return;
        setGroupReview(review);
        setDecisions(initialGroupDecisions(review));
        setProvenanceDrafts({});
        setSuggestionOutdated(false);
        setAppliedSuggestion(null);
        setSuggestionRenewed(false);
        setSuggestionCheckError(false);
        setPendingOppositeDecision(null);
      })
      .catch(() => {
        if (!cancelled) setGroupReviewError(true);
      });
    return () => { cancelled = true; };
  }, [reviewing, isReviewingDecided, loadReview, reviewReloadToken]);

  const proposedFields = useMemo(() => {
    if (!reviewing) return [];
    return Object.entries(reviewing.proposed_data ?? {})
      .filter(([field]) => !field.startsWith(INTERNAL_PROPOSED_DATA_PREFIX));
  }, [reviewing]);

  const openReview = (proposal: PublicCropChangeProposal): void => {
    setReviewing(proposal);
    setReviewNote('');
    setFailedDecision(null);
    setGroupReview(null);
    setGroupReviewError(false);
    setDecisions({});
    setProvenanceDrafts({});
    setSuggestionOutdated(false);
    setAppliedSuggestion(null);
    setSuggestionRenewed(false);
    setSuggestionCheckError(false);
    setPendingOppositeDecision(null);
    setReturnFocusToNote(false);
    setDiscardConfirmOpen(false);
    setMessageDraftDirty(false);
    setInternalNoteDraftDirty(false);
    setTextLossDecision(null);
  };

  const [openedRequest, setOpenedRequest] = useState<PublicCropChangeProposal | null>(null);
  if (requestedReview && requestedReview !== openedRequest) {
    setOpenedRequest(requestedReview);
    openReview(requestedReview);
  }

  const initialDecisions = useMemo(
    () => (groupReview ? initialGroupDecisions(groupReview) : null),
    [groupReview],
  );
  const hasChangedGroupDecisions = !isReviewingDecided && initialDecisions !== null
    && Object.entries(initialDecisions).some(([key, initial]) => {
      const current = decisions[key];
      if (!current) return false;
      if (current.decision !== initial.decision) return true;
      return current.decision === 'reject' && current.note.trim() !== '';
    });
  const hasProvenanceDraft = !isReviewingDecided
    && Object.values(provenanceDrafts).some((draft) => draft?.enabled);
  const hasUnsavedReviewInput = (!isReviewingDecided && reviewNote.trim() !== '')
    || hasChangedGroupDecisions
    || hasProvenanceDraft
    || messageDraftDirty
    || internalNoteDraftDirty;

  const finishCloseReview = (): void => {
    setPendingOppositeDecision(null);
    setReturnFocusToNote(false);
    setDiscardConfirmOpen(false);
    setMessageDraftDirty(false);
    setInternalNoteDraftDirty(false);
    setTextLossDecision(null);
    textLossAfterWarningRef.current = null;
    setReviewNote('');
    setFailedDecision(null);
    setDecisions({});
    setProvenanceDrafts({});
    setReviewing(null);
  };

  /** A decision or closing keeps neither an unsaved note nor an unsent message. */
  const hasUnsavedText = messageDraftDirty || internalNoteDraftDirty;
  // The confirmations hand the focus back to whatever held it when they opened.
  const focusUnsavedText = (): void => {
    if (messageDraftDirty) messageInputRef.current?.focus();
    else if (internalNoteDraftDirty) internalNoteInputRef.current?.focus();
  };

  const closeReview = (): void => {
    if (busyAction !== null) return;
    if (hasUnsavedReviewInput) {
      focusUnsavedText();
      setDiscardConfirmOpen(true);
      return;
    }
    finishCloseReview();
  };

  useEffect(() => {
    if (pendingOppositeDecision === null && returnFocusToNote) {
      reviewNoteInputRef.current?.focus();
    }
  }, [pendingOppositeDecision, returnFocusToNote]);

  const editNoteAfterWarning = (): void => {
    setReturnFocusToNote(true);
    setPendingOppositeDecision(null);
  };

  const shouldConfirmOppositeNote = (action: 'approve' | 'reject'): boolean => {
    if (!appliedSuggestion) return false;
    const opposite = (appliedSuggestion.recommendation === 'reject' && action === 'approve')
      || (appliedSuggestion.recommendation === 'approve' && action === 'reject');
    if (!opposite) return false;
    const draft = appliedSuggestion.noteDraft;
    return draft.trim() !== '' && reviewNote.trim() !== '' && reviewNote === draft;
  };

  const askAboutText = (decision: Decision): void => {
    focusUnsavedText();
    setTextLossDecision(decision);
  };

  const decide = (decision: Decision): void => {
    if (decision === 'reopen') void handleReopenFromDialog();
    else void review(decision);
  };

  const requestDecision = (decision: Decision): void => {
    if (hasUnsavedText) askAboutText(decision);
    else decide(decision);
  };

  const handleReviewClick = (action: 'approve' | 'reject'): void => {
    if (shouldConfirmOppositeNote(action)) {
      setPendingOppositeDecision(action);
      return;
    }
    requestDecision(action);
  };

  const review = async (action: 'approve' | 'reject'): Promise<void> => {
    if (!reviewing) return;
    setFailedDecision(null);
    const done = await onReview(reviewing, action, reviewNote.trim(), {
      review: groupReview,
      groupDecisions: action === 'approve' && groupReview
        ? groupDecisionsPayload(groupReview, decisions)
        : undefined,
      groupProvenance: action === 'approve' && groupReview
        ? buildGroupProvenancePayload(groupReview, decisions, provenanceDrafts)
        : undefined,
      aiSuggestionSubmittedAt: shownSuggestion?.submitted_at,
    });
    if (done === 'failed') {
      setFailedDecision(action);
      return;
    }
    if (done === false) {
      setGroupReview(null);
      setGroupReviewError(false);
      setReviewReloadToken((value) => value + 1);
      return;
    }
    finishCloseReview();
  };

  // The pressed button was disabled while the request ran, so its focus is gone.
  useEffect(() => {
    if (!failedDecision || busyAction !== null) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.getAttribute('role') !== 'dialog'
      && !active.matches(':disabled')) return;
    (failedDecision === 'reject' ? rejectButtonRef : approveButtonRef).current?.focus();
  }, [failedDecision, busyAction]);

  /**
   * Fills the form from the AI suggestion after rechecking it (#2751, #3164):
   * a contribution changed meanwhile marks it outdated, a newer suggestion is
   * shown first with a notice. Nothing is saved until "Approve" or "Reject".
   */
  const takeOverSuggestion = async (): Promise<void> => {
    const shown = groupReview;
    if (!reviewing || !shown?.ai_suggestion) return;
    setSuggestionCheckError(false);
    let fresh: PublicCropProposalReview;
    try {
      fresh = await loadReview(reviewing);
    } catch {
      setSuggestionCheckError(true);
      return;
    }
    const suggestion = fresh.ai_suggestion;
    if (!suggestion || suggestion.outdated || !sameReviewedState(shown, fresh)) {
      setSuggestionOutdated(true);
      setSuggestionRenewed(false);
      return;
    }
    if (suggestion.submitted_at !== shown.ai_suggestion.submitted_at) {
      setGroupReview({ ...shown, ai_suggestion: suggestion });
      setAppliedSuggestion(null);
      setSuggestionRenewed(true);
      return;
    }
    setDecisions(suggestedGroupDecisions(shown, suggestion));
    const appliedDraft = suggestion.review_note_draft
      ? suggestion.review_note_draft.slice(0, REVIEW_NOTE_MAX_LENGTH)
      : '';
    if (appliedDraft) {
      setReviewNote(appliedDraft);
    }
    setSuggestionRenewed(false);
    setAppliedSuggestion({
      recommendation: suggestion.recommendation,
      noteDraft: appliedDraft,
    });
  };

  const handleMergeCandidate = async (candidate: PublicCropProposalMergeCandidate): Promise<void> => {
    if (!reviewing || !onMerge || !candidate.can_merge) return;
    const merged = await onMerge(reviewing, candidate.proposal_id);
    if (merged) {
      setReviewing(merged);
      setGroupReview(null);
      setGroupReviewError(false);
      setReviewReloadToken((value) => value + 1);
    }
  };

  const sortColumnLabels: Record<SortColumn, string> = {
    entry: t('library.moderation.contributions.columns.entry'),
    kind: t('library.moderation.contributions.columns.kind'),
    proposer: t('library.moderation.columns.proposer'),
    date: isRejectedView
      ? t('library.moderation.contributions.columns.rejectedAt')
      : t('library.moderation.columns.date'),
  };
  const sortHeaderProps = (column: SortColumn) => ({ column, sort, onSortChange: setSort });

  const originalNameLine = (proposal: PublicCropChangeProposal): string => {
    const name = proposal.public_crop_original_name;
    if (!name) return '';
    const language = getLanguageDisplayName(
      proposal.public_crop_original_language_code, i18n.resolvedLanguage ?? FALLBACK_LANGUAGE,
    );
    return language
      ? t('library.moderation.contributions.originalNameWithLanguage', { name, language })
      : t('library.moderation.contributions.originalName', { name });
  };

  const isNewPublish = reviewing?.kind === 'new_publish';
  const restoreVersion = reviewing?.restore_version;
  const reviewLoading = reviewing !== null && !isReviewingDecided && groupReview === null && !groupReviewError;
  const blocker = groupReview ? approvalBlocker(groupReview, decisions) : 'notApprovable';
  const partial = groupReview ? hasRejectedGroup(groupReview, decisions) : false;
  const preferReject = groupReview !== null
    && appliedSuggestion?.recommendation === 'reject'
    && allRejectableGroupsRejected(groupReview, decisions);
  const approveDisabledReason = busyAction !== null
    ? t('common:disabledReasons.busy')
    : reviewLoading
      ? t('library.moderation.contributions.groups.loading')
      : blocker === 'noGroupAccepted'
        ? t('library.moderation.contributions.groups.noGroupAccepted')
        : blocker === 'notApprovable'
          ? t('library.moderation.contributions.groups.rejectOnly')
          : '';
  const reviewStatusMessage = !isReviewingDecided && groupReview
    ? groupReview.groups.some(isResolvableConflict)
      ? 'library.moderation.contributions.groups.conflictIntro'
      : REVIEW_STATUS_MESSAGES[groupReview.status]
    : undefined;
  const reviewReasons = reviewing && showRoutingDetails ? proposalReviewReasons(reviewing) : [];

  const handleReopenFromDialog = async (): Promise<void> => {
    if (!reviewing || !onReopen) return;
    const reopened = await onReopen(reviewing);
    if (reopened !== false) {
      finishCloseReview();
    }
  };

  return (
    <Paper
      component="section"
      aria-labelledby={titleId}
      variant="outlined"
      sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 1 }}
      data-decision-list="contributions"
    >
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1}
        useFlexGap
        sx={{
          mb: 0.5,
          alignItems: { xs: 'flex-start', sm: 'center' },
          justifyContent: 'space-between',
          flexWrap: 'wrap',
        }}
      >
        <Typography component="h2" id={titleId} variant="h6" tabIndex={-1} data-decision-heading>
          {t('library.moderation.contributions.title')}
        </Typography>
        {onStatusViewChange ? (
          <ToggleButtonGroup
            exclusive
            size="small"
            value={statusView}
            onChange={handleStatusChange}
            aria-label={t('library.moderation.contributions.statusFilter.label')}
            sx={{
              maxWidth: '100%',
              '& .MuiToggleButton-root': {
                minHeight: 36,
                px: { xs: 1, sm: 1.5 },
                textTransform: 'none',
                fontWeight: 600,
                lineHeight: 1.25,
              },
            }}
          >
            <ToggleButton value="pending" disabled={busyAction !== null}>
              {t('library.moderation.contributions.statusFilter.pending')}
            </ToggleButton>
            <ToggleButton value="rejected" disabled={busyAction !== null}>
              {t('library.moderation.contributions.statusFilter.rejected')}
            </ToggleButton>
            <ToggleButton value="new_replies" disabled={busyAction !== null}>
              {newRepliesCount > 0
                ? t('library.moderation.tabs.withCount', {
                  label: t('library.moderation.contributions.statusFilter.new_replies'),
                  total: newRepliesCount,
                })
                : t('library.moderation.contributions.statusFilter.new_replies')}
            </ToggleButton>
          </ToggleButtonGroup>
        ) : null}
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {isRejectedView
          ? t('library.moderation.contributions.rejectedIntro')
          : isNewRepliesView
            ? t('library.moderation.contributions.newRepliesIntro')
            : t('library.moderation.contributions.intro')}
      </Typography>
      {statusView === 'pending' && aiSuggestionEvaluation && aiSuggestionEvaluation.total > 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }} data-testid="ai-suggestion-evaluation">
          {t('library.moderation.contributions.aiSuggestion.evaluation', {
            days: aiSuggestionEvaluation.window_days,
            matched: aiSuggestionEvaluation.matched,
            changed: aiSuggestionEvaluation.changed,
            opposite: aiSuggestionEvaluation.opposite,
            unclear: aiSuggestionEvaluation.unclear,
          })}
        </Typography>
      ) : null}
      {!loading && onDiscardPackage ? (
        <ChangePackageList
          packages={shownPackages}
          busy={busyAction !== null}
          formatDate={formatDate}
          onReviewAll={setBulkPackage}
          onReviewChange={(proposal) => openReview(proposal)}
          onDiscard={onDiscardPackage}
        />
      ) : null}
      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} />
        </Box>
      ) : proposals.length === 0 && shownPackages.length > 0 ? null : proposals.length === 0 ? (
        <Typography color="text.secondary">
          {isRejectedView
            ? t('library.moderation.contributions.rejectedEmpty')
            : isNewRepliesView
              ? t('library.moderation.contributions.newRepliesEmpty')
              : t('library.moderation.contributions.empty')}
        </Typography>
      ) : (
        <>
        {showFilterToolbar ? (
          <ChangeProposalQueueToolbar
            filters={filters}
            contributors={filterOptions.contributors}
            crops={filterOptions.crops}
            selectedCount={selectedShown.length}
            busy={busyAction !== null}
            showBulkActions={bulkEnabled}
            showAiSuggestionFilter={statusView === 'pending'}
            onFiltersChange={changeFilters}
            onBulkApprove={() => setBulkProposals(selectedShown)}
            sortControl={isNarrow ? (
              <ModerationSortSelect
                columns={SORT_COLUMNS.map((column) => ({ column, label: sortColumnLabels[column] }))}
                sort={sort}
                onSortChange={setSort}
              />
            ) : null}
          />
        ) : null}
        {shown.length === 0 ? (
          <Typography color="text.secondary">
            {t('library.moderation.contributions.filters.empty')}
          </Typography>
        ) : (
        <TableContainer>
          <Table
            size="small"
            aria-label={t('library.moderation.contributions.title')}
            // Recovers the last few pixels the action column needs at 375px.
            sx={{ '& .MuiTableCell-root': { px: { xs: 1, sm: 2 } } }}
          >
            <TableHead>
              <TableRow>
                {bulkEnabled ? (
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={allShownSelected}
                      indeterminate={!allShownSelected && selectedShown.length > 0}
                      disabled={busyAction !== null}
                      onChange={toggleAllShown}
                      slotProps={{ input: { 'aria-label': t('library.moderation.contributions.bulk.selectAll') } }}
                    />
                  </TableCell>
                ) : null}
                <SortableTableCell {...sortHeaderProps('entry')}>{sortColumnLabels.entry}</SortableTableCell>
                <SortableTableCell {...sortHeaderProps('kind')} sx={kindCellSx}>
                  {sortColumnLabels.kind}
                </SortableTableCell>
                <SortableTableCell {...sortHeaderProps('proposer')} sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                  {sortColumnLabels.proposer}
                </SortableTableCell>
                <SortableTableCell {...sortHeaderProps('date')} sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                  {sortColumnLabels.date}
                </SortableTableCell>
                <TableCell align="right">{t('library.moderation.columns.actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.map((proposal) => {
                const contributorLabel = formatModeratedContributorLabel(
                  t, proposal.proposed_by_label, proposal.contributor_id,
                );
                const dateLabel = formatDate(shownDate(proposal, statusView));
                return (
                <TableRow
                  key={proposal.id}
                  selected={bulkEnabled && selectedIds.has(proposal.id)}
                  data-decision-row={`proposal:${proposal.id}`}
                  aria-label={entryLabel(proposal)}
                  tabIndex={-1}
                >
                  {bulkEnabled ? (
                    <TableCell padding="checkbox">
                      <Checkbox
                        checked={selectedIds.has(proposal.id)}
                        disabled={busyAction !== null}
                        onChange={() => toggleSelected(proposal.id)}
                        slotProps={{ input: {
                          'aria-label': t('library.moderation.contributions.bulk.select', { name: entryLabel(proposal) }),
                        } }}
                      />
                    </TableCell>
                  ) : null}
                  <TableCell sx={entryCellSx}>
                    {entryLabel(proposal)}
                    {proposal.public_crop_original_name ? (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                        {originalNameLine(proposal)}
                      </Typography>
                    ) : null}
                    {isNarrow ? (
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ display: 'block', overflowWrap: 'anywhere' }}
                        data-testid={`proposal-narrow-meta-${proposal.id}`}
                      >
                        {[contributorLabel, dateLabel].filter(Boolean).join(' · ')}
                      </Typography>
                    ) : null}
                    {(isNewRepliesView && proposal.status !== 'pending')
                      || (proposal.message_state && SHOWN_MESSAGE_STATES.has(proposal.message_state))
                      || (proposal.internal_note_count ?? 0) > 0
                      || showsAiSuggestion(proposal) ? (
                      <Stack direction="row" spacing={0.5} useFlexGap sx={{ mt: 0.5, flexWrap: 'wrap' }}>
                        {isNewRepliesView && proposal.status !== 'pending' ? (
                          <Chip
                            size="small"
                            color={contributionStatusColor(proposal.status)}
                            label={t(`library.contributions.status.${proposal.status}`)}
                          />
                        ) : null}
                        {proposal.message_state && SHOWN_MESSAGE_STATES.has(proposal.message_state) ? (
                          <Chip
                            size="small"
                            variant="outlined"
                            color={proposal.message_state === 'reply_received' ? 'info' : 'default'}
                            label={t(`library.moderation.contributions.messageState.${proposal.message_state}`)}
                            data-testid={`proposal-message-state-${proposal.id}`}
                          />
                        ) : null}
                        {(proposal.internal_note_count ?? 0) > 0 ? (
                          <Chip
                            size="small"
                            variant="outlined"
                            icon={<LockOutlinedIcon fontSize="small" />}
                            label={proposal.internal_note_count}
                            aria-label={t('library.internalNotes.countLabel', {
                              count: proposal.internal_note_count,
                            })}
                            data-testid={`proposal-internal-notes-${proposal.id}`}
                          />
                        ) : null}
                        {showsAiSuggestion(proposal) && proposal.ai_suggestion ? (
                          <ModerationSuggestionChip marker={proposal.ai_suggestion} proposalId={proposal.id} />
                        ) : null}
                      </Stack>
                    ) : null}
                    {kindMovesOnPhone && isPhone ? (
                      <Box sx={{ mt: 0.5 }}>
                        <Chip
                          size="small"
                          label={t(`library.moderation.contributions.kind.${proposal.kind ?? 'edit'}`)}
                        />
                      </Box>
                    ) : null}
                  </TableCell>
                  <TableCell sx={kindCellSx}>
                    <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                      <Chip
                        size="small"
                        label={t(`library.moderation.contributions.kind.${proposal.kind ?? 'edit'}`)}
                      />
                      <Box
                        component="span"
                        sx={{ display: { xs: 'none', sm: 'contents' } }}
                      >
                        <OriginChips proposal={proposal} t={t} />
                      </Box>
                    </Stack>
                  </TableCell>
                  {/* Shown in the entry cell's secondary line below `md` so sorted rows stay readable (#3359). */}
                  <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                    {contributorLabel}
                  </TableCell>
                  <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                    {dateLabel}
                  </TableCell>
                  <TableCell align="right">
                    {isDecidedRow(proposal) ? (
                      <Stack
                        direction="row"
                        spacing={0.75}
                        useFlexGap
                        sx={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}
                      >
                        <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                          <Button
                            size="small"
                            variant="text"
                            disabled={busyAction !== null}
                            onClick={() => openReview(proposal)}
                          >
                            {t('library.moderation.contributions.viewDetails')}
                          </Button>
                        </DisabledActionTooltip>
                        {onReopen && proposal.status === 'rejected' ? (
                          <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                            <Button
                              size="small"
                              variant="outlined"
                              startIcon={<ReplayOutlinedIcon />}
                              disabled={busyAction !== null}
                              onClick={() => { void onReopen(proposal); }}
                            >
                              {t('library.moderation.contributions.reopen')}
                            </Button>
                          </DisabledActionTooltip>
                        ) : null}
                      </Stack>
                    ) : (
                      <DisabledActionTooltip title={busyAction !== null ? t('common:disabledReasons.busy') : ''}>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<RateReviewOutlinedIcon />}
                          disabled={busyAction !== null}
                          onClick={() => openReview(proposal)}
                          sx={{ px: { xs: 1, sm: 3 }, minWidth: 0 }}
                        >
                          {t('library.moderation.contributions.review')}
                        </Button>
                      </DisabledActionTooltip>
                    )}
                  </TableCell>
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
        )}
        </>
      )}
      {bulkProposals && loadBulkPreview && onBulkApprove ? (
        <ChangeProposalBulkApprovalDialog
          proposals={bulkProposals}
          approvalOrder={proposals.map((proposal) => proposal.id)}
          formatDate={formatDate}
          loadPreview={loadBulkPreview}
          onApprove={(items) => onBulkApprove(items)}
          onClose={() => setBulkProposals(null)}
          onReview={openReview}
          reviewOpen={reviewing !== null}
          reloadKey={refreshToken}
        />
      ) : null}
      {bulkPackage && loadBulkPreview && onConfirmPackage ? (
        <ChangeProposalBulkApprovalDialog
          proposals={bulkPackage.proposals}
          formatDate={formatDate}
          loadPreview={loadBulkPreview}
          onApprove={(items, last) => onConfirmPackage(bulkPackage, items, last)}
          onClose={() => setBulkPackage(null)}
          onReview={openReview}
          reviewOpen={reviewing !== null}
          reloadKey={refreshToken}
          packageName={bulkPackage.token_name || bulkPackage.token_prefix}
        />
      ) : null}

      <Dialog
        open={reviewing !== null}
        onClose={(_event, reason) => {
          if (reason !== 'backdropClick') closeReview();
        }}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>{t('library.moderation.contributions.dialogTitle')}</DialogTitle>
        <DialogContent>
          {reviewing ? (
            <Stack spacing={2} sx={{ mt: 1 }}>
              <Typography variant="body2">
                {isNewPublish
                  ? t('library.moderation.contributions.dialogIntroNewPublish', { name: entryLabel(reviewing) })
                  : typeof restoreVersion === 'number'
                    ? t('library.moderation.contributions.dialogIntroRestore', {
                      name: entryLabel(reviewing), version: restoreVersion,
                    })
                    : t('library.moderation.contributions.dialogIntroEdit', { name: entryLabel(reviewing) })}
                {reviewing.public_crop_original_name ? (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    {originalNameLine(reviewing)}
                  </Typography>
                ) : null}
              </Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Box>
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {t('library.moderation.contributions.proposedBy', {
                      name: formatModeratedContributorLabel(t, reviewing.proposed_by_label, reviewing.contributor_id),
                      date: formatDate(reviewing.created_at),
                    })}
                  </Typography>
                  {reviewing.values_updated_at ? (
                    <Typography variant="body2" color="text.secondary">
                      {t('library.contributions.updatedAt', { date: formatDate(reviewing.values_updated_at) })}
                    </Typography>
                  ) : null}
                </Box>
                {onManageContributor && typeof reviewing.contributor_id === 'number' ? (
                  <Button
                    size="small"
                    startIcon={<ManageAccountsOutlinedIcon />}
                    disabled={busyAction !== null}
                    onClick={() => onManageContributor(reviewing.contributor_id as number)}
                  >
                    {t('library.moderation.trust.manage')}
                  </Button>
                ) : null}
              </Stack>
              {reviewReasons.length > 0 ? (
                <Typography variant="body2" color="text.secondary" data-testid="proposal-review-reasons">
                  {t('library.moderation.contributions.reviewReasons', {
                    reasons: reviewReasons
                      .map((reason) => t(`library.moderation.contributions.reviewReason.${reason}`))
                      .join(', '),
                  })}
                </Typography>
              ) : null}
              {showRoutingDetails && reviewing.paired_contribution ? (
                <Alert severity="info" data-testid="proposal-paired-live">
                  {t('library.moderation.contributions.pairedLive', { id: reviewing.paired_contribution })}
                </Alert>
              ) : null}
              <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                <Chip
                  size="small"
                  label={t(`library.moderation.contributions.kind.${reviewing.kind ?? 'edit'}`)}
                />
                <OriginChips proposal={reviewing} t={t} />
              </Stack>
              {reviewing.origin_declared_agent ? (
                <Alert severity="info">
                  {t('library.moderation.contributions.origin.agentTooltip')}
                </Alert>
              ) : null}
              {reviewing.base_status === 'unknown' ? (
                <Alert severity="warning">
                  {t('library.moderation.contributions.unknownBase')}
                </Alert>
              ) : null}
              {groupReview?.identity_conflict ? (
                <Alert severity="error">
                  {t('library.moderation.contributions.groups.identityConflict', {
                    name: groupReview.identity_conflict.label,
                  })}
                </Alert>
              ) : null}
              {groupReview && (
                (groupReview.name_suggestions?.length ?? 0) > 0
                || groupReview.type_name_match
                || groupReview.contributor_note
              ) ? (
                <Alert severity="warning" data-testid="proposal-name-hints">
                  <Stack spacing={1}>
                    {(groupReview.name_suggestions?.length ?? 0) > 0 || groupReview.type_name_match ? (
                      <>
                        {(groupReview.name_suggestions?.length ?? 0) > 0 ? (
                          <Typography variant="subtitle2">
                            {t('library.nameHints.moderation.title')}
                          </Typography>
                        ) : null}
                        <PublicCropNameHintList
                          suggestions={groupReview.name_suggestions ?? []}
                          typeNameMatch={groupReview.type_name_match}
                          speciesName={typeNameSpeciesName(
                            groupReview.type_name_species,
                            normalizeLanguageTag(i18n.resolvedLanguage ?? i18n.language) ?? FALLBACK_LANGUAGE,
                          )}
                          context="moderation"
                          renderActions={(item) => (
                            <Link
                              href={`/app/crop-library?cropId=${item.id}`}
                              target="_blank"
                              rel="noopener"
                              variant="body2"
                            >
                              {t('library.publishWizard.duplicateViewLink')}
                            </Link>
                          )}
                        />
                      </>
                    ) : null}
                    {groupReview.contributor_note ? (
                      <Typography variant="body2">
                        {t('library.nameHints.moderation.contributorNote', {
                          note: groupReview.contributor_note,
                        })}
                      </Typography>
                    ) : null}
                  </Stack>
                </Alert>
              ) : null}
              {groupReview?.merge_candidates && groupReview.merge_candidates.length > 0 ? (
                <Stack spacing={1}>
                  {groupReview.merge_candidates.map((candidate) => (
                    <Alert
                      key={candidate.proposal_id}
                      severity={candidate.can_merge ? 'warning' : 'info'}
                      // Beside the button, the text has no room left on phones (#3503).
                      sx={{
                        flexWrap: { xs: 'wrap', sm: 'nowrap' },
                        '& .MuiAlert-message': { flex: { xs: '1 1 0', sm: '0 1 auto' }, minWidth: 0 },
                        '& .MuiAlert-action': {
                          flexBasis: { xs: '100%', sm: 'auto' },
                          justifyContent: 'flex-end',
                          pt: { xs: 0, sm: 0.5 },
                          pl: { xs: 0, sm: 2 },
                        },
                      }}
                      action={candidate.can_merge && onMerge ? (
                        <Button
                          color="inherit"
                          size="small"
                          startIcon={<MergeTypeOutlinedIcon />}
                          disabled={busyAction !== null}
                          onClick={() => void handleMergeCandidate(candidate)}
                          sx={{ px: { xs: 1, sm: 3 } }}
                        >
                          {t('library.moderation.contributions.mergeCandidates.mergeAction')}
                        </Button>
                      ) : undefined}
                    >
                      {candidate.can_merge
                        ? t('library.moderation.contributions.mergeCandidates.sameContributor', {
                          id: candidate.proposal_id,
                          date: formatDate(candidate.created_at),
                        })
                        : candidate.match_reason === 'pending_exact_identity'
                          ? t('library.moderation.contributions.mergeCandidates.pendingIdentity', {
                            id: candidate.proposal_id,
                            name: candidate.public_crop_label,
                            contributor: formatModeratedContributorLabel(
                              t, candidate.contributor?.display_name, candidate.contributor?.id,
                            ),
                          })
                          : t('library.moderation.contributions.mergeCandidates.otherContributor', {
                            id: candidate.proposal_id,
                            contributor: formatModeratedContributorLabel(
                              t, candidate.contributor?.display_name, candidate.contributor?.id,
                            ),
                          })}
                    </Alert>
                  ))}
                </Stack>
              ) : null}
              {reviewStatusMessage ? (
                <Alert severity={groupReview?.status === 'conflict' || groupReview?.status === 'parent_changed' ? 'warning' : 'error'}>
                  {t(reviewStatusMessage)}
                </Alert>
              ) : null}
              {groupReviewError ? (
                <Alert severity="error">{t('library.moderation.contributions.groups.loadError')}</Alert>
              ) : null}
              {reviewLoading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
                  <CircularProgress size={24} aria-label={t('library.moderation.contributions.groups.loading')} />
                </Box>
              ) : null}
              {groupReview && shownSuggestion ? (
                <ModerationSuggestionPanel
                  suggestion={shownSuggestion}
                  review={groupReview}
                  outdated={suggestionOutdated || shownSuggestion.outdated}
                  applied={appliedSuggestion !== null}
                  appliedReject={appliedSuggestion?.recommendation === 'reject'}
                  renewed={suggestionRenewed}
                  busy={busyAction !== null}
                  formatDate={formatDate}
                  onUse={() => { void takeOverSuggestion(); }}
                />
              ) : null}
              {suggestionCheckError ? (
                <Alert severity="error">{t('library.moderation.contributions.aiSuggestion.checkError')}</Alert>
              ) : null}
              {groupReview?.species_correction ? (
                <SpeciesCorrectionSummary correction={groupReview.species_correction} />
              ) : null}
              {groupReview && groupReview.groups.length > 0 ? (
                <ChangeProposalGroupReview
                  review={groupReview}
                  decisions={decisions}
                  provenanceDrafts={provenanceDrafts}
                  disabled={busyAction !== null}
                  onDecisionChange={(group, decision) => setDecisions((current) => ({
                    ...current, [group]: decision,
                  }))}
                  onProvenanceChange={(group, draft) => setProvenanceDrafts((current) => {
                    if (draft === null) {
                      const next = { ...current };
                      delete next[group];
                      return next;
                    }
                    return { ...current, [group]: draft };
                  })}
                />
              ) : reviewLoading ? null : proposedFields.length === 0 ? (
                isNewPublish || reviewing.kind === 'species_correction' ? null : (
                  <Typography color="text.secondary">
                    {t('library.moderation.contributions.noFieldChanges')}
                  </Typography>
                )
              ) : (
                <TableContainer>
                  <Table size="small" aria-label={t('library.moderation.contributions.dialogTitle')}>
                    <TableHead>
                      <TableRow>
                        <TableCell>{t('library.moderation.contributions.columns.field')}</TableCell>
                        <TableCell>{t('library.moderation.contributions.columns.value')}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {proposedFields.map(([field, value]) => (
                        <TableRow key={field}>
                          <TableCell>{getCropFieldLabel(field, t, measurements)}</TableCell>
                          <TableCell sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                            {formatHistoryChangeValue(value, field, t, measurements, Object.fromEntries(proposedFields))}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
              <ContributionMessageThread
                key={reviewing.id}
                role="moderator"
                contributionId={reviewing.id}
                disabled={busyAction !== null}
                showDecision={false}
                onChanged={onMessagesChanged}
                onDirtyChange={setMessageDraftDirty}
                inputRef={messageInputRef}
              />
              <ContributionInternalNotes
                key={`notes-${reviewing.id}`}
                contributionId={reviewing.id}
                disabled={busyAction !== null}
                onCountChange={onInternalNotesChanged}
                onDirtyChange={setInternalNoteDraftDirty}
                inputRef={internalNoteInputRef}
              />
              {isReviewingDecided ? (
                <Alert severity="info">
                  <Stack spacing={0.5}>
                    <Typography variant="body2">
                      {reviewing.status === 'rejected'
                        ? t('library.moderation.contributions.rejectedBy', {
                          name: reviewing.reviewed_by_label || t('library.anonymousAuthor'),
                          date: formatDate(reviewing.reviewed_at ?? reviewing.updated_at),
                        })
                        : `${t(`library.contributions.status.${reviewing.status}`)} · ${
                          reviewing.reviewed_by_label
                            ? t('library.contributions.reviewedAtBy', {
                              date: formatDate(reviewing.reviewed_at ?? reviewing.updated_at),
                              name: reviewing.reviewed_by_label,
                            })
                            : t('library.contributions.reviewedAt', {
                              date: formatDate(reviewing.reviewed_at ?? reviewing.updated_at),
                            })}`}
                    </Typography>
                    {reviewing.status === 'partially_approved' && (reviewing.group_decisions?.length ?? 0) > 0 ? (
                      <ContributionDecisionSummary
                        status={reviewing.status}
                        groups={reviewing.group_decisions}
                        note={reviewing.review_note ?? ''}
                        showStatusHeading={false}
                      />
                    ) : reviewing.review_note ? (
                      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        {t('library.moderation.contributions.rejectedNote', { note: reviewing.review_note })}
                      </Typography>
                    ) : null}
                  </Stack>
                </Alert>
              ) : (() => {
                const contributorLanguageCode = normalizeLanguageTag(reviewing.contributor_language);
                const contributorLanguageLabel = contributorLanguageCode
                  ? getLanguageDisplayName(
                    contributorLanguageCode,
                    i18n.resolvedLanguage ?? FALLBACK_LANGUAGE,
                  )
                  : t('library.moderation.contributions.contributorLanguageUnknown');
                const languageHint = contributorLanguageCode
                  ? t('library.moderation.contributions.reviewNoteLanguageKnownHint')
                  : t('library.moderation.contributions.reviewNoteLanguageUnknownHint');
                return (
                  <Stack spacing={0.5}>
                    <Divider sx={{ mb: 1 }} data-testid="review-feedback-divider" />
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ overflowWrap: 'anywhere' }}
                      data-testid="review-note-contributor-language"
                    >
                      {t('library.moderation.contributions.contributorLanguage', {
                        language: contributorLanguageLabel,
                      })}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ overflowWrap: 'anywhere' }}
                      data-testid="review-note-sender-name"
                    >
                      {t('library.contributionMessages.shownAs', { name: moderatorSenderName })}
                    </Typography>
                    <TextField
                      inputRef={reviewNoteInputRef}
                      label={t('library.moderation.contributions.reviewNote')}
                      helperText={`${t('library.moderation.contributions.reviewNoteHint')} ${languageHint}`}
                      value={reviewNote}
                      onChange={(event) => setReviewNote(event.target.value)}
                      size="small"
                      multiline
                      minRows={2}
                      fullWidth
                      slotProps={{ htmlInput: { maxLength: REVIEW_NOTE_MAX_LENGTH } }}
                    />
                  </Stack>
                );
              })()}
            </Stack>
          ) : null}
        </DialogContent>
        {failedDecision ? (
          // Outside the scrolling content, so it shows wherever the dialog is scrolled to.
          <Box sx={{ px: 3, pt: 1 }}>
            <Alert severity="error">{t('library.moderation.actionError')}</Alert>
          </Box>
        ) : null}
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={closeReview} disabled={busyAction !== null}>
            {isReviewingDecided ? t('common:actions.close') : t('library.moderation.cancel')}
          </Button>
          {isReviewingDecided ? (
            onReopen && reviewing?.status === 'rejected' ? (
              <Button
                variant="contained"
                startIcon={<ReplayOutlinedIcon />}
                disabled={busyAction !== null}
                onClick={() => requestDecision('reopen')}
              >
                {busyAction !== null
                  ? t('library.moderation.saving')
                  : t('library.moderation.contributions.reopen')}
              </Button>
            ) : null
          ) : (
            <>
              <Button
                ref={rejectButtonRef}
                variant={preferReject ? 'contained' : 'outlined'}
                color="error"
                startIcon={<CloseOutlinedIcon />}
                disabled={busyAction !== null}
                onClick={() => handleReviewClick('reject')}
              >
                {t('library.moderation.reject')}
              </Button>
              <DisabledActionTooltip title={approveDisabledReason}>
                <Button
                  ref={approveButtonRef}
                  variant={preferReject ? 'outlined' : 'contained'}
                  startIcon={<CheckOutlinedIcon />}
                  disabled={approveDisabledReason !== ''}
                  onClick={() => handleReviewClick('approve')}
                >
                  {busyAction !== null
                    ? t('library.moderation.saving')
                    : partial
                      ? t('library.moderation.contributions.groups.approvePartial')
                      : t('library.moderation.approve')}
                </Button>
              </DisabledActionTooltip>
            </>
          )}
        </DialogActions>
      </Dialog>

      <DiscardChangesConfirmation
        open={discardConfirmOpen}
        onKeep={() => setDiscardConfirmOpen(false)}
        onDiscard={finishCloseReview}
      />

      <ConfirmationDialog
        open={textLossDecision !== null}
        title={t('library.moderation.contributions.unsentText.title')}
        message={t(`library.moderation.contributions.unsentText.${
          messageDraftDirty && internalNoteDraftDirty ? 'both' : internalNoteDraftDirty ? 'note' : 'message'
        }`)}
        cancelLabel={t('form.discardCancel')}
        confirmLabel={t('form.discardConfirm')}
        fullWidth
        actionsSx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
        onCancel={() => setTextLossDecision(null)}
        onConfirm={() => {
          setTextLossDecision(null);
          if (textLossDecision) decide(textLossDecision);
        }}
      />

      <Dialog
        open={pendingOppositeDecision !== null}
        onClose={() => setPendingOppositeDecision(null)}
        disableRestoreFocus={returnFocusToNote}
        slotProps={{
          transition: {
            onExited: () => {
              // One question after the other: the next one opens once this one is gone.
              const next = textLossAfterWarningRef.current;
              textLossAfterWarningRef.current = null;
              if (next) askAboutText(next);
              if (returnFocusToNote) {
                setReturnFocusToNote(false);
                reviewNoteInputRef.current?.focus();
              }
            },
          },
        }}
        fullWidth
        maxWidth="xs"
        data-testid="ai-suggestion-opposite-dialog"
      >
        <DialogTitle>{t('library.moderation.contributions.aiSuggestion.oppositeNoteTitle')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            {t('library.moderation.contributions.aiSuggestion.oppositeNoteBody')}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={editNoteAfterWarning} disabled={busyAction !== null}>
            {t('library.moderation.contributions.aiSuggestion.editNote')}
          </Button>
          <Button
            variant="contained"
            color={pendingOppositeDecision === 'reject' ? 'error' : 'primary'}
            disabled={busyAction !== null}
            onClick={() => {
              const action = pendingOppositeDecision;
              setPendingOppositeDecision(null);
              if (!action) return;
              if (hasUnsavedText) textLossAfterWarningRef.current = action;
              else decide(action);
            }}
          >
            {t('library.moderation.contributions.aiSuggestion.sendAnyway')}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}

export default memo(ChangeProposalQueue);
