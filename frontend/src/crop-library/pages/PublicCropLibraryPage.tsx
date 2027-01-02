import { resolveBotanicalNameDisplay } from '../../crops/botanicalNameFallback';
import { CropSpeciesEditDialog } from '../components/CropSpeciesEditDialog';
import { PublicCropVarietyImportDialog } from '../components/PublicCropVarietyImportDialog';
import { PublicCropLinkStatus, PublicCropVarietySummary } from '../components/PublicCropImportMetadata';
import { publicCropRestoreErrorKey } from '../publicCropRestoreError';
import { fetchOpenContributionCount } from '../moderationCounts';
import { moderationTabPath } from '../moderationTabs';
import { countPublicCropVarieties, getPublicCropImportAction, PUBLIC_CROP_IMPORT_LABELS } from '../publicCropImportActions';
import { PublicCropBatchImportDialog } from '../components/PublicCropBatchImportDialog';
import { PublicCropBatchActions, PublicCropBatchSelectButton } from '../components/PublicCropBatchSelection';
import { usePublicCropBatchSelection } from '../hooks/usePublicCropBatchSelection';
import { ExistingCropLinkDialog, type CropLinkCandidate } from '../../crops/ExistingCropLinkDialog';
import { SpecificPropertiesDetails } from '../../crops/SpecificPropertiesDetails';
import { hasSpecificPropertyValues } from '../../crops/specificProperties';
import { loadRetryAlertSx } from '../../components/loadRetryStyles';
import LoadRetryButton from '../../components/LoadRetryButton';
import { CropGerminationDetails } from '../../crops/CropGerminationDetails';
import { getGerminationDetailRows } from '../../crops/germination';
import { SITE_HEALTH_FIELDS, formatSiteHealthValue, publicLifeCycleDetailFields } from '../../crops/siteHealth';
import { PlantHealthChips } from '../../crops/PlantHealthChips';
import { CropSearchFilterButton, CropSearchToolbar } from '../../crops/CropSearchToolbar';
import { measureAvailableViewportHeight } from '../../utils/availableViewportHeight';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type UIEvent } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import axios from 'axios';
import { hasCropIdParam, readCropIdParam } from '../../compat/legacyCropNames';
import TranslateOutlinedIcon from '@mui/icons-material/TranslateOutlined';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormHelperText,
  IconButton,
  InputLabel,
  ListItemButton,
  Menu,
  MenuItem,
  Select,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';
import AddOutlinedIcon from '@mui/icons-material/AddOutlined';
import ArrowBackOutlinedIcon from '@mui/icons-material/ArrowBackOutlined';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import RestoreOutlinedIcon from '@mui/icons-material/RestoreOutlined';
import SearchOutlinedIcon from '@mui/icons-material/SearchOutlined';
import SpaOutlinedIcon from '@mui/icons-material/SpaOutlined';
import SyncOutlinedIcon from '@mui/icons-material/SyncOutlined';
import { cropSpeciesAPI, publicCropAPI, publicLibraryModeratorRequestAPI } from '../../api/api';
import { expectedYieldUnitLabel, formatExpectedYield } from '../../crops/cropDetailFormatters';
import type {
  CropSpeciesChangePointer,
  CropSpeciesChangeSuccessor,
  CultivationType,
  Crop,
  ImportPublicCropConfirmationRequiredError,
  PublicCrop,
  PublicCropDiscussionComment,
  PublicCropRemovalReason,
  PublicCropRevision,
  PublicCropSpeciesRelinkResponse,
  PublicCropUnavailableError,
} from '../../api/types';
import { useAuth } from '../../auth/useAuth';
import { useGuestDemoGuard } from '../../auth/useGuestDemoGuard';
import { GuestDemoNotice } from '../../components/GuestDemoNotice';
import PageContainer from '../../components/layout/PageContainer';
import { DetailPageActions } from '../../components/layout/DetailPageActions';
import { useTranslation } from '../../i18n';
import { getLanguageDisplayName, normalizeLanguageTag } from '../../i18n/languages';
import { findFirstInvalidControl, focusFirstInvalidField } from '../../utils/formValidation';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { dataCeilingMessage, extractApiErrorCode, LIBRARY_EDITOR_MODERATOR_REQUIRED_CODE } from '../../api/errors';
import { LocalizedMarkdownNotes } from '../components/LocalizedMarkdownNotes';
import { formatSpeciesChangePointer } from '../speciesChangePointer';
import { buildCropHierarchy, findSpeciesCrop, getCropSpeciesKey, type CropHierarchyItemKind } from '../../crops/cropHierarchy';
import {
  GROWTH_DURATION_FIELDS, growthDurationLabelKey, publicCropGrowthDurationTypes,
} from '../../crops/growthDurations';
import { filterCropGroupsForSearch } from '../../crops/cropGroupSearch';
import { CropForm } from '../../crops/CropForm';
import { CropTitleSelectorButton } from '../../crops/CropTitleSelectorButton';
import { CropVarietiesOverview } from '../../crops/CropVarietiesOverview';
import {
  buildPublicCropEditChanges,
  publicCropToCropFormData,
} from '../../crops/publicCropFormAdapter';
import { useCommandContextTag, useRegisterCommands } from '../../commands/useCommandContext';
import type { RootLayoutOutletContext, TopbarContextAction } from '../../navigation/topbarTypes';
import { useTopbarContextActions } from '../../hooks/useTopbarContextActions';
import { createPublicCropLibraryCommandSpecs } from '../publicCropLibraryCommandSpecs';
import { usePublicCropDiscussion } from '../hooks/usePublicCropDiscussion';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import {
  getPublicCropDescription,
  getPublicCropName,
  getPublicCropTitle,
} from '../publicCropDisplay';
import { applySavedCrops, withProjectImportStatus } from '../publicCropListMerge';
import { MultilingualTextFieldSection } from '../components/MultilingualTextFieldSection';
import { AppTooltip } from '../../components/AppTooltip';
import { CropTimingDetails } from '../../crops/CropTimingDetails';
import { CropSeedDetails, type CropSeedRateRow, type ValueSource } from '../../crops/CropSeedDetails';
import { hasAnyDetailValue, hasDetailValue } from '../../crops/cropDetailFieldVisibility';
import { VarietyValueLegend } from '../../crops/VarietyValueLegend';
import { PublicCropHierarchyList } from '../../crops/PublicCropHierarchyList';
import { CropSpeciesPendingChip } from '../../crops/CropSpeciesPendingChip';
import { isCropSpeciesPending } from '../../crops/cropSpeciesPending';
import {
  normalizePublicCropSearchQuery,
  publicCropMatchesSearchQuery,
} from '../../crops/publicCropSearchMatch';
import { PublicCropFiltersPopover } from '../components/PublicCropFiltersPopover';
import { getNutrientDemandLabel } from '../../crops/nutrientDemand';
import { getSeedTypeLabel } from '../../crops/seedType';
import {
  EMPTY_PUBLIC_CROP_FILTERS,
  countActivePublicCropFilters,
  getPublicCropFilterOptions,
  matchesPublicCropFilters,
  type PublicCropFilterState,
} from '../publicCropFilters';
import { buildLibraryCompanionRows, formRowsToLibraryItems, type CompanionFormRow } from '../../crops/companions';
import { LibraryCompanionsSection } from '../components/publicCropLibrary/LibraryCompanionsSection';
import { DetailGrid, DetailRow, DetailSection } from '../../components/layout/DetailPrimitives';
import { EppoCodeLink } from '../components/EppoCodeLink';
import { VersionCard } from '../components/publicCropLibrary/VersionCard';
import { CommentForm } from '../components/publicCropLibrary/CommentForm';
import { AnonymousPostingNotice } from '../components/publicCropLibrary/AnonymousPostingNotice';
import { ThreadCommentBranch } from '../components/publicCropLibrary/DiscussionComment';
import { PublicCropMobileSelectorDialog } from '../components/publicCropLibrary/PublicCropMobileSelectorDialog';
import { ImportConflictDialog } from '../components/publicCropLibrary/ImportConflictDialog';
import { PublicCropSpeciesRelinkDialog } from '../components/PublicCropSpeciesRelinkDialog';
import { usePlantFamilies } from '../../crops/plantFamilies';
import { detailHeaderRowSx, detailHeaderTitleColumnSx, detailHeaderTitleTextSx } from '../../components/layout/detailHeaderStyles';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import { PublicCropTranslationDialog } from '../components/PublicCropTranslationDialog';
import { FieldProvenanceDialog } from '../components/FieldProvenanceDialog';
import { FieldProvenanceIndicator } from '../components/FieldProvenanceIndicator';
import {
  hasVisibleProvenance,
  provenanceGroupKeyForField,
  resolveEffectiveFieldProvenance,
} from '../provenanceGroups';
import { MyContributionsView, type ContributionsScope } from '../components/MyContributionsView';
import {
  PUBLIC_CROP_TAB_BY_INDEX,
  PUBLIC_CROP_TAB_INDEX_BY_PARAM,
  SELECTED_PUBLIC_CROP_STORAGE_KEY,
  arePublicValuesEqual,
  buildPublicCropDescriptionDrafts,
  buildThreadCommentTree,
  clearStoredPublicCropSelection,
  formatDiscussionPreview,
  getPublicAuthorLabel,
  formatSpacingInMeters,
  formatDepthRangeInMeters,
  getCropTitle,
  getHarvestMethodLabel,
  getLanguageLabel,
  getPublicCropOriginalLanguageCode,
  getPublicCropTabIndex,
  getStoredPublicCropLibraryViewState,
  getStoredPublicCropId,
  isEmptyPublicValue,
  parsePublicCropId,
  storePublicCropLibraryViewState,
  type PublicCropLibraryViewState,
} from '../components/publicCropLibrary/formatters';
import { formatCalendarDate } from '../../utils/dateFormat';
import { useMeasurements } from '../../hooks/useMeasurements';
import { useScrollTopOnSelection } from '../../hooks/useScrollTopOnSelection';
import { readsTheSame, valuesBeforeRevisions } from '../../crops/cropMeasurements';

type PublicCropLoadStatus = 'loading' | 'success' | 'error';

interface UnavailablePublicCropNotice {
  cropId: number;
  entryStatus: 'withdrawn' | 'removed' | null;
  sourceCropId: number | null;
  canRestore: boolean;
  /** Where a crop species change sent the entry (#2762). */
  replacedBy: CropSpeciesChangePointer | null;
  /** Sent only to those who may know which entry it was (#3474). */
  identity: { name: string; variety: string } | null;
  removalReason: PublicCropRemovalReason | null;
}

function isEntryUnavailableError(error: unknown): boolean {
  return axios.isAxiosError(error)
    && [403, 404, 410].includes(error.response?.status ?? 0);
}

function parseUnavailablePublicCropNotice(
  cropId: number,
  error: unknown,
): UnavailablePublicCropNotice {
  const data = axios.isAxiosError(error)
    ? (error.response?.data as PublicCropUnavailableError | undefined)
    : undefined;
  const entryStatus = data?.entry_status === 'withdrawn' || data?.entry_status === 'removed'
    ? data.entry_status
    : null;
  const sourceCropId = typeof data?.source_crop_id === 'number' && Number.isFinite(data.source_crop_id)
    ? data.source_crop_id
    : null;
  return {
    cropId: typeof data?.public_crop_id === 'number' && Number.isFinite(data.public_crop_id)
      ? data.public_crop_id
      : cropId,
    entryStatus,
    sourceCropId,
    canRestore: data?.can_restore === true,
    replacedBy: data?.replaced_by && Array.isArray(data.replaced_by.successors)
      ? data.replaced_by
      : null,
    identity: data?.display_name
      ? { name: data.display_name, variety: data.variety ?? '' }
      : null,
    removalReason: data?.removal_reason ?? null,
  };
}

interface ContributionsReturnState {
  librarySearch: string;
}

function readContributionsReturnSearch(state: unknown): string {
  const search = (state as Partial<ContributionsReturnState> | null)?.librarySearch;
  return typeof search === 'string' && !search.includes('view=contributions') ? search : '';
}

export default function PublicCropLibraryPage() {
  const { user, refreshUser, activeProjectId } = useAuth();
  const { isGuestDemo, restrictionMessage, blockInGuestDemo } = useGuestDemoGuard();
  const { t, i18n } = useTranslation('crops');
  const measurements = useMeasurements();
  const unitSystem = measurements.system;
  const plantFamilies = usePlantFamilies();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const setTopbarContextActions = outletContext?.setTopbarContextActions;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isContributionsView = searchParams.get('view') === 'contributions';
  const contributionsScopeFromUrl: ContributionsScope = searchParams.get('scope') === 'project' ? 'project' : 'mine';
  const contributionIdFromUrl = parsePublicCropId(searchParams.get('contributionId'));
  const contributionsPublicCropIdFromUrl = parsePublicCropId(searchParams.get('publicCropId'));
  const selectedCropParam = readCropIdParam(searchParams);
  const selectedCropIdFromUrl = parsePublicCropId(selectedCropParam);
  const selectedTopicIdFromUrl = parsePublicCropId(searchParams.get('discussionId'));
  const hasExplicitLibraryState = (
    isContributionsView
    || hasCropIdParam(searchParams)
    || searchParams.has('tab')
    || searchParams.has('discussionId')
  );
  const storedViewState = hasExplicitLibraryState ? null : getStoredPublicCropLibraryViewState();
  const activeTab = getPublicCropTabIndex(searchParams.get('tab'), selectedTopicIdFromUrl);
  const activeTabRef = useRef<number>(activeTab);
  const [rangeMenuAnchor, setRangeMenuAnchor] = useState<HTMLElement | null>(null);
  const [showEmptyRanges, setShowEmptyRanges] = useState(false);
  const selectedTopicId = activeTab === PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion ? selectedTopicIdFromUrl : null;
  // The import dialog hands its search text over; it replaces the remembered one.
  const [handedOverQuery] = useState(() => searchParams.get('q'));
  const [query, setQuery] = useState(() => handedOverQuery ?? storedViewState?.query ?? '');
  const [isSearchInputFocused, setIsSearchInputFocused] = useState(false);
  const [crops, setCrops] = useState<PublicCrop[]>([]);
  const [selectedCropId, setSelectedCropId] = useState<number | null>(() => (
    selectedCropIdFromUrl ?? storedViewState?.cropId ?? getStoredPublicCropId()
  ));
  const selectedCropIdRef = useRef<number | null>(selectedCropId);
  // Tracks the cropId our own navigation last targeted while navigate() is
  // still in flight (`undefined` = idle, `null` = deselection in flight,
  // `number` = selection in flight). Distinguishing `undefined` from `null`
  // keeps a deselection from snapping back to a still-stale URL cropId.
  const pendingNavigationCropIdRef = useRef<number | null | undefined>(undefined);
  const missingCropCheckRef = useRef<number | null>(null);
  const [loadStatus, setLoadStatus] = useState<PublicCropLoadStatus>('loading');
  const [loadError, setLoadError] = useState('');
  const [unavailableEntry, setUnavailableEntry] = useState<UnavailablePublicCropNotice | null>(null);
  const [restoringUnavailableEntry, setRestoringUnavailableEntry] = useState(false);
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topicTitle, setTopicTitle] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [newTopicErrors, setNewTopicErrors] = useState<{ title: boolean; body: boolean }>({ title: false, body: false });
  const [topicRevision, setTopicRevision] = useState<number | undefined>();
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [submittingComment, setSubmittingComment] = useState(false);
  const submittingCommentRef = useRef(false);
  const [importingId, setImportingId] = useState<number | null>(null);
  const importInFlight = useRef(false);
  const [linkImport, setLinkImport] = useState<{ publicCrop: PublicCrop; candidates: CropLinkCandidate[] } | null>(null);
  const [importConflict, setImportConflict] = useState<{
    publicCropId: number;
    name: string;
    existingCropId?: number;
    varietyChange: { from: string; to: string } | null;
    allowNew: boolean;
  } | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [translationDialogOpen, setTranslationDialogOpen] = useState(false);
  const [relinkSpeciesDialogOpen, setRelinkSpeciesDialogOpen] = useState(false);
  const [speciesEditorId, setSpeciesEditorId] = useState<number | null>(null);
  // The edit form resets whenever its crop changes, so a species saved from
  // inside it is shown through this override and merged into the list only
  // once the form closes.
  const [savedSpeciesEppo, setSavedSpeciesEppo] = useState<{ speciesId: number; eppoCode: string } | null>(null);
  const [provenanceDialogOpen, setProvenanceDialogOpen] = useState(false);
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const [removeDialogIsOwn, setRemoveDialogIsOwn] = useState(false);
  const [removeDialogCropName, setRemoveDialogCropName] = useState('');
  const [removeReason, setRemoveReason] = useState<PublicCropRemovalReason | ''>('');
  const [removeReasonError, setRemoveReasonError] = useState(false);
  const [removeFocusRequest, setRemoveFocusRequest] = useState(0);
  const [removing, setRemoving] = useState(false);
  const removingRef = useRef(false);
  const [descriptionDrafts, setDescriptionDrafts] = useState<Record<string, string>>({});
  const [mobileSelectorOpen, setMobileSelectorOpen] = useState(false);
  const [selectedSpeciesViewKey, setSelectedSpeciesViewKey] = useState<string | null>(null);
  const [revertingVersion, setRevertingVersion] = useState<number | null>(null);
  const [libraryFilters, setLibraryFilters] = useState<PublicCropFilterState>(EMPTY_PUBLIC_CROP_FILTERS);
  const [libraryFilterAnchorEl, setLibraryFilterAnchorEl] = useState<HTMLElement | null>(null);
  const isLibraryFilterPopoverOpen = Boolean(libraryFilterAnchorEl);
  const activeLibraryFilterCount = countActivePublicCropFilters(libraryFilters);
  const isMobile = useMediaQuery('(max-width:600px)');
  const useCompactLibraryLayout = useMediaQuery('(max-width:899.95px)');
  const libraryFilterButton = <CropSearchFilterButton
    activeCount={activeLibraryFilterCount}
    open={isLibraryFilterPopoverOpen}
    popoverId="public-crop-filters-popover"
    touch={useCompactLibraryLayout}
    onClick={(event) => setLibraryFilterAnchorEl(event.currentTarget)}
  />;
  const libraryAreaRef = useRef<HTMLDivElement>(null);
  // How tall the two-pane area is allowed to be, measured directly from where it
  // actually starts in the viewport rather than guessed via a hardcoded "chrome
  // height" offset (which drifts whenever the surrounding header/layout changes
  // and silently leaves the panes shorter than the available space).
  const [libraryAreaMaxHeight, setLibraryAreaMaxHeight] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cropListRef = useRef<HTMLUListElement>(null);
  const cropListScrollTopRef = useRef<number>(handedOverQuery === null ? storedViewState?.listScrollTop ?? 0 : 0);
  const cropListRequestIdRef = useRef(0);
  // Crops this client has saved, kept until a list response catches up with
  // them. Bumping cropListRequestIdRef on save only discards list requests
  // that are already in flight; one started right after the save (the search
  // box refreshes on a debounce) still carries pre-save data and would
  // otherwise write the old values straight back over the saved ones.
  const savedCropsRef = useRef<Map<number, PublicCrop>>(new Map());
  const newTopicButtonRef = useRef<HTMLButtonElement>(null);
  const newTopicTitleInputRef = useRef<HTMLInputElement>(null);
  const newTopicTitleContainerRef = useRef<HTMLDivElement>(null);
  const newTopicBodyInputRef = useRef<HTMLInputElement>(null);
  const newTopicBodyContainerRef = useRef<HTMLDivElement>(null);
  const removeReasonFieldRef = useRef<HTMLDivElement>(null);
  const activeCommentFormInputRef = useRef<HTMLInputElement>(null);
  const replyActionRefs = useRef(new Map<number, HTMLButtonElement>());
  const commentRefs = useRef(new Map<number, HTMLDivElement>());
  const [commentActionMenu, setCommentActionMenu] = useState<{ commentId: number; anchorElement: HTMLElement } | null>(null);
  const [pendingFocusCommentId, setPendingFocusCommentId] = useState<number | null>(null);
  const isCropLoading = loadStatus === 'loading';
  const hasUnavailableNotice = Boolean(unavailableEntry);
  const successorEntries = useMemo(
    () => (unavailableEntry?.replacedBy?.successors ?? []).filter(
      (successor): successor is CropSpeciesChangeSuccessor & { public_crop_id: number } => (
        successor.public_crop_id !== null
      ),
    ),
    [unavailableEntry],
  );
  const isContributionsViewRef = useRef<boolean>(isContributionsView);
  useLayoutEffect(() => {
    activeTabRef.current = activeTab;
    isContributionsViewRef.current = isContributionsView;
  }, [activeTab, isContributionsView]);
  useLayoutEffect(() => {
    if (useCompactLibraryLayout || isContributionsView) {
      return undefined;
    }
    const element = libraryAreaRef.current;
    if (!element) {
      return undefined;
    }
    const BOTTOM_MARGIN_PX = 24;
    const updateMaxHeight = () => {
      setLibraryAreaMaxHeight(
        measureAvailableViewportHeight(element, { minHeight: 0, bottomMargin: BOTTOM_MARGIN_PX }),
      );
    };
    updateMaxHeight();
    window.addEventListener('resize', updateMaxHeight);
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateMaxHeight) : undefined;
    resizeObserver?.observe(document.body);
    return () => {
      window.removeEventListener('resize', updateMaxHeight);
      resizeObserver?.disconnect();
    };
  }, [useCompactLibraryLayout, isContributionsView, loadError, isCropLoading, hasUnavailableNotice]);
  // The guest demo may read and import, but every write to the shared library is rejected.
  const canEditPublicCrop = Boolean(user) && !isGuestDemo;
  const guestDemoEditReason = isGuestDemo ? restrictionMessage('cropLibraryEdit') : undefined;
  const canModeratePublicLibrary = Boolean(user?.is_public_library_moderator || user?.is_staff || user?.is_superuser);
  // Only moderators edit library entries directly; everyone else contributes from their own crops (#2417).
  const directEditDisabledReason = guestDemoEditReason
    ?? (canModeratePublicLibrary ? undefined : t('library.page.edit.moderatorsOnly'));
  const canManageModeratorRequests = Boolean(user?.is_staff || user?.is_superuser);
  const [pendingModerationCount, setPendingModerationCount] = useState(0);

  useEffect(() => {
    if (!canModeratePublicLibrary) {
      setPendingModerationCount(0);
      return undefined;
    }
    let cancelled = false;
    // Same queues the moderation page itself reads (proposed species, open
    // contributions and pending moderator requests); page_size:1 keeps these to
    // cheap count-only calls.
    const countOf = async (request: Promise<{ data: { count: number } }>): Promise<number> => (
      (await request).data.count
    );
    const countRequests: Array<Promise<number>> = [
      countOf(cropSpeciesAPI.list({ status: 'proposed', page_size: 1 })),
      fetchOpenContributionCount(),
    ];
    if (canManageModeratorRequests) {
      countRequests.push(countOf(publicLibraryModeratorRequestAPI.list({ status: 'pending', page_size: 1 })));
    }
    Promise.all(countRequests)
      .then((counts) => {
        if (cancelled) return;
        setPendingModerationCount(counts.reduce((total, count) => total + count, 0));
      })
      .catch(() => {
        if (!cancelled) setPendingModerationCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [canManageModeratorRequests, canModeratePublicLibrary]);

  const focusSearch = useCallback(() => {
    if (useCompactLibraryLayout) {
      setMobileSelectorOpen(true);
      return;
    }
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [useCompactLibraryLayout]);

  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage);
  const anonymousLabel = t('library.anonymousAuthor');

  const navigateToLibraryState = useCallback(({
    cropId,
    tab,
    discussionId,
    replace = false,
  }: {
    cropId: number | null;
    tab?: number;
    discussionId?: number | null;
    replace?: boolean;
  }): void => {
    // Built from scratch (never read back from the current URL) so this is a
    // pure function of its own arguments: this page only ever owns cropId,
    // tab and discussionId, so there is nothing to preserve from "the current
    // search" — and nothing to go stale. A previous version rebuilt the next
    // URL on top of a ref mirroring `location`, refreshed only by an effect
    // running one render behind; selecting several crops in quick
    // succession (fast clicks, arrow-key repeat) called that version before
    // the ref had caught up, so a later call could build its URL from an
    // already-superseded base and even skip navigating entirely — read as
    // the crop list (and the import/update button) jumping back to an
    // earlier selection after a fast pick. Not reading any "current" state
    // here removes that failure mode structurally instead of papering over it.
    const nextParams = new URLSearchParams();
    if (cropId !== null) {
      nextParams.set('cropId', String(cropId));

      const nextTab = tab ?? activeTabRef.current;
      const tabParam = PUBLIC_CROP_TAB_BY_INDEX[nextTab] ?? 'details';
      if (tabParam !== 'details') {
        nextParams.set('tab', tabParam);
      }

      const nextDiscussionId = tabParam === 'discussion' ? (discussionId ?? null) : null;
      if (nextDiscussionId !== null) {
        nextParams.set('discussionId', String(nextDiscussionId));
        nextParams.set('tab', 'discussion');
      }
    }

    if (isContributionsViewRef.current) {
      return;
    }
    const nextSearch = nextParams.toString();
    navigate({ search: nextSearch ? `?${nextSearch}` : '' }, { replace });
  }, [navigate]);

  const navigateToContributionsState = useCallback((options: {
    scope?: ContributionsScope;
    contributionId?: number | null;
    publicCropId?: number | null;
    replace?: boolean;
  } = {}): void => {
    const nextParams = new URLSearchParams({ view: 'contributions' });
    const nextScope = options.scope ?? contributionsScopeFromUrl;
    if (nextScope === 'project') {
      nextParams.set('scope', 'project');
    }
    const nextContributionId = options.contributionId !== undefined
      ? options.contributionId
      : contributionIdFromUrl;
    if (nextContributionId !== null) {
      nextParams.set('contributionId', String(nextContributionId));
    }
    const nextPublicCropId = options.publicCropId !== undefined
      ? options.publicCropId
      : contributionsPublicCropIdFromUrl;
    if (nextPublicCropId !== null) {
      nextParams.set('publicCropId', String(nextPublicCropId));
    }
    navigate(
      { search: `?${nextParams.toString()}` },
      { replace: options.replace ?? false, state: location.state },
    );
  }, [contributionIdFromUrl, contributionsPublicCropIdFromUrl, contributionsScopeFromUrl, location.state, navigate]);

  const openMyContributions = useCallback((): void => {
    const state: ContributionsReturnState = { librarySearch: location.search };
    navigate({ search: '?view=contributions' }, { state });
  }, [location.search, navigate]);

  const returnToLibrary = useCallback((): void => {
    const returnSearch = readContributionsReturnSearch(location.state);
    navigate({ search: returnSearch }, { replace: false });
  }, [location.state, navigate]);

  const updateSelectedCropId = useCallback((
    cropId: number | null,
    options: { replace?: boolean; speciesViewKey?: string | null; preserveUnavailableNotice?: boolean } = {},
  ): void => {
    if (cropId !== null || !options.preserveUnavailableNotice) {
      setUnavailableEntry(null);
    }
    setSelectedSpeciesViewKey(options.speciesViewKey ?? null);
    setSelectedCropId(cropId);
    selectedCropIdRef.current = cropId;
    // navigate() (called below via navigateToLibraryState) is asynchronous —
    // searchParams won't reflect `cropId` until it resolves, some renders
    // later. Recorded here so the URL-to-state sync effect can tell "the URL
    // just hasn't caught up with our own pick yet" apart from a genuine
    // external navigation, instead of reading the still-stale URL as more
    // authoritative and snapping selectedCropId back to the previous
    // value in the meantime (see pendingNavigationCropIdRef below).
    pendingNavigationCropIdRef.current = cropId;
    if (cropId === null) {
      clearStoredPublicCropSelection();
    } else {
      window.localStorage.setItem(SELECTED_PUBLIC_CROP_STORAGE_KEY, String(cropId));
    }
    navigateToLibraryState({
      cropId,
      tab: activeTabRef.current,
      discussionId: null,
      replace: options.replace ?? true,
    });
  }, [navigateToLibraryState]);

  const selectedCrop = useMemo(
    () => crops.find((crop) => crop.id === selectedCropId) ?? null,
    [crops, selectedCropId],
  );
  const detailPaneRef = useScrollTopOnSelection(selectedCrop?.id);
  const isOwnPublicCrop = Boolean(selectedCrop?.is_contributor);
  const canWithdrawOwnEntry = Boolean(
    selectedCrop
    && selectedCrop.status === 'published'
    && isOwnPublicCrop
    && canEditPublicCrop,
  );
  const isDetailsTab = activeTab === PUBLIC_CROP_TAB_INDEX_BY_PARAM.details;
  const hasOverflowMenuActions = isDetailsTab || canWithdrawOwnEntry;

  const handleSelectedTopicMissing = useCallback((): void => {
    if (selectedCrop === null) return;
    navigateToLibraryState({
      cropId: selectedCrop.id,
      tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
      discussionId: null,
      replace: true,
    });
  }, [navigateToLibraryState, selectedCrop]);

  const {
    topics,
    comments,
    versions,
    collaborationStatus,
    commentsStatus,
    reload: reloadCollaboration,
    refreshComments,
    refreshTopicsAndComments,
    applyCreatedTopic,
    clearComments,
  } = usePublicCropDiscussion({
    cropId: selectedCrop?.id ?? null,
    topicId: selectedTopicId,
    liveUpdates: Boolean(user),
    onSelectedTopicMissing: handleSelectedTopicMissing,
  });

  const reloadDiscussionAfterNameChange = useCallback(async (): Promise<void> => {
    if (selectedTopicId !== null) {
      await refreshTopicsAndComments();
    } else if (selectedCrop !== null) {
      await reloadCollaboration(selectedCrop.id);
    }
  }, [refreshTopicsAndComments, reloadCollaboration, selectedCrop, selectedTopicId]);
  const anonymousPostingNotice = user && !isGuestDemo && !user.public_display_name ? (
    <AnonymousPostingNotice t={t} onSaved={reloadDiscussionAfterNameChange} />
  ) : null;

  const selectMobileCrop = useCallback((crop: PublicCrop, itemKind: CropHierarchyItemKind, speciesKey: string): void => {
    updateSelectedCropId(crop.id, { replace: false, speciesViewKey: itemKind === 'species' ? speciesKey : null });
    setMobileSelectorOpen(false);
  }, [updateSelectedCropId]);

  const persistViewState = useCallback((overrides: Partial<PublicCropLibraryViewState> = {}): void => {
    if (selectedCrop === null) {
      return;
    }

    const tab = PUBLIC_CROP_TAB_BY_INDEX[activeTab] ?? 'details';
    storePublicCropLibraryViewState({
      cropId: selectedCrop.id,
      tab,
      discussionId: tab === 'discussion' ? selectedTopicId : null,
      query,
      listScrollTop: cropListScrollTopRef.current,
      ...overrides,
    });
  }, [activeTab, query, selectedCrop, selectedTopicId]);

  const handleCropListScroll = useCallback((event: UIEvent<HTMLUListElement>): void => {
    cropListScrollTopRef.current = event.currentTarget.scrollTop;
    persistViewState({ listScrollTop: event.currentTarget.scrollTop });
  }, [persistViewState]);

  const formatDate = useCallback((value?: string | null): string => {
    if (!value) {
      return t('library.page.unknownDate');
    }
    return formatCalendarDate(value);
  }, [t]);
  const libraryFilterOptions = useMemo(() => getPublicCropFilterOptions(crops), [crops]);
  const normalizedSearchQuery = normalizePublicCropSearchQuery(query);
  const filterMatchingLibraryCrops = useMemo(
    () => crops.filter((crop) => matchesPublicCropFilters(
      crop, libraryFilters, measurements, libraryFilterOptions.plantHealthValues, libraryFilterOptions.generalEntries,
    )),
    [crops, libraryFilters, measurements, libraryFilterOptions.plantHealthValues, libraryFilterOptions.generalEntries],
  );
  const matchesLibrarySearchQuery = useCallback(
    (crop: PublicCrop, searchQuery: string) => publicCropMatchesSearchQuery(crop, searchQuery, {
      getPlantFamilyName: plantFamilies.getName,
    }),
    [plantFamilies.getName],
  );
  const filteredLibraryCrops = useMemo(
    () => filterCropGroupsForSearch({
      crops,
      filterMatchingCrops: filterMatchingLibraryCrops,
      normalizedSearchQuery,
      matchesSearchQuery: matchesLibrarySearchQuery,
    }).filteredCrops,
    [crops, filterMatchingLibraryCrops, matchesLibrarySearchQuery, normalizedSearchQuery],
  );
  const batch = usePublicCropBatchSelection(activeProjectId, filteredLibraryCrops);
  const selectedCropSpeciesKey = selectedCrop ? getCropSpeciesKey(selectedCrop) : null;
  const isSelectedSpeciesEntry = Boolean(selectedCrop && !(selectedCrop.variety || '').trim());
  const isSpeciesView = Boolean(
    selectedCrop
    && (
      isSelectedSpeciesEntry
      || (selectedSpeciesViewKey !== null && selectedSpeciesViewKey === selectedCropSpeciesKey)
    ),
  );
  const selectedSpeciesCrop = useMemo(
    () => findSpeciesCrop(selectedCrop, crops),
    [crops, selectedCrop],
  );
  // Converted to the project `Crop` shape (matching units/field names) so the edit
  // form can reuse the same crop/variety inheritance highlighting as the project side.
  const editFormCrops = useMemo(
    () => crops.map((crop) => publicCropToCropFormData(crop, unitSystem)),
    [crops, unitSystem],
  );
  // Memoized so this stays referentially stable across re-renders that don't
  // actually change the selected crop (e.g. the notes-draft state update
  // that runs while the edit dialog is open). CropForm resets its draft
  // whenever this reference changes, so an unmemoized object literal here
  // would silently discard in-progress edits (e.g. a variety rename) the
  // moment any unrelated state in this component updates.
  const editFormCrop = useMemo(
    () => (selectedCrop ? publicCropToCropFormData(selectedCrop, unitSystem, selectedSpeciesCrop) : undefined),
    [selectedCrop, selectedSpeciesCrop, unitSystem],
  );
  const publicCropHierarchyItems = useMemo(
    () => buildCropHierarchy(crops, language),
    [crops, language],
  );
  const publicVarietySiblings = useMemo(
    () => (
      selectedCropSpeciesKey
        ? publicCropHierarchyItems.filter((item) => (
          item.kind === 'variety'
          && item.speciesKey === selectedCropSpeciesKey
          && item.crop?.id !== selectedCrop?.id
        ))
        : []
    ),
    [publicCropHierarchyItems, selectedCrop, selectedCropSpeciesKey],
  );
  const publicVarietyRows = useMemo(
    () => publicVarietySiblings
      .filter((variety): variety is typeof variety & { crop: PublicCrop } => Boolean(variety.crop))
      .map((variety) => ({
        crop: publicCropToCropFormData(variety.crop, unitSystem, selectedSpeciesCrop),
        label: variety.label,
      })),
    [publicVarietySiblings, selectedSpeciesCrop, unitSystem],
  );
  // The full page loads the entire catalog with listAll. Its filters only affect the browser.
  const varietyCounts = useMemo(() => isSelectedSpeciesEntry
    ? countPublicCropVarieties(crops, selectedCrop?.crop_species) : undefined, [crops, isSelectedSpeciesEntry, selectedCrop?.crop_species]);
  const primaryImport = getPublicCropImportAction(selectedCrop, varietyCounts?.unlinked);
  const hasSeparateUpdate = primaryImport === 'varieties' && !selectedCrop?.project_import_status?.is_up_to_date;
  const getPublicFieldValue = useCallback(<TValue,>(field: keyof PublicCrop, value: TValue): TValue => {
    if (
      selectedCrop?.variety
      && !isSpeciesView
      && selectedSpeciesCrop
      && isEmptyPublicValue(value)
    ) {
      return selectedSpeciesCrop[field] as TValue;
    }
    return value;
  }, [isSpeciesView, selectedCrop?.variety, selectedSpeciesCrop]);
  const publicBotanicalName = resolveBotanicalNameDisplay(
    getPublicFieldValue('botanical_name', selectedCrop?.botanical_name),
    selectedCrop?.crop_species_scientific_name,
  );
  // Newest first: the entry's values after each version, and before the oldest one.
  const versionValues = useMemo(() => versions.reduce<Readonly<Record<string, unknown>>[]>((values, revision) => (
    [...values, valuesBeforeRevisions(values[values.length - 1], [revision.changed_fields ?? []])]
  ), [{ ...selectedCrop }]), [selectedCrop, versions]);
  const publicPlanningType = getPublicFieldValue(
    'recommended_planning_type', selectedCrop?.recommended_planning_type,
  );
  const publicLifeCycleRows = selectedCrop ? publicLifeCycleDetailFields(publicPlanningType)
    .map(field => ({ field, value: getPublicFieldValue(field, selectedCrop[field]) }))
    .filter(row => hasDetailValue(row.value)) : [];
  const sowingDepth = getPublicFieldValue('sowing_depth_m', selectedCrop?.sowing_depth_m);
  const sowingDepthMax = getPublicFieldValue('sowing_depth_max_m', selectedCrop?.sowing_depth_max_m);
  const harvestMethod = getPublicFieldValue('harvest_method', selectedCrop?.harvest_method);
  const expectedYield = getPublicFieldValue('expected_yield', selectedCrop?.expected_yield);
  const expectedYieldUnit = expectedYieldUnitLabel(harvestMethod, t, measurements);
  const showSowingDepth = showEmptyRanges || hasAnyDetailValue(sowingDepth, sowingDepthMax);
  const germinationRows = selectedCrop ? getGerminationDetailRows(
    field => getPublicFieldValue(field, selectedCrop[field]), showEmptyRanges,
  ) : [];
  // A variety entry shows its species entry's neighbours (only that one carries them).
  const companionSourceCrop = selectedCrop && (selectedCrop.variety || '').trim()
    ? selectedSpeciesCrop
    : selectedCrop;
  const selectedCompanionRows = useMemo(
    () => (companionSourceCrop
      ? buildLibraryCompanionRows(
        companionSourceCrop,
        crops,
        (familyKey) => t('companions.familyLabel', { name: plantFamilies.getName(familyKey) }),
        (speciesName) => t('companions.speciesGroupLabel', { name: speciesName }),
      )
      : []),
    [companionSourceCrop, crops, plantFamilies, t],
  );
  const publicPlantHealth = selectedCrop ? getPublicFieldValue('plant_health', selectedCrop.plant_health) : null;
  const getPublicFieldSource = useCallback((field: keyof PublicCrop): ValueSource | null => {
    if (isSpeciesView || !selectedCrop?.variety || !selectedSpeciesCrop) {
      return null;
    }
    const ownValue = selectedCrop[field];
    if (isEmptyPublicValue(ownValue)) {
      return null;
    }
    if (field === 'light_requirement') {
      return 'ownValue';
    }
    const cropValue = selectedSpeciesCrop[field];
    return arePublicValuesEqual(ownValue, cropValue)
      || readsTheSame(field, ownValue, cropValue, measurements, { ...selectedCrop }, { ...selectedSpeciesCrop })
      ? null : 'ownValue';
  }, [isSpeciesView, measurements, selectedCrop, selectedSpeciesCrop]);
  const renderFieldProvenance = useCallback((field: keyof PublicCrop, fieldLabel: string) => {
    const provenance = resolveEffectiveFieldProvenance(
      selectedCrop,
      field,
      !isSpeciesView ? selectedSpeciesCrop : null,
    );
    if (!hasVisibleProvenance(provenance)) return null;
    return (
      <FieldProvenanceIndicator
        provenance={provenance}
        display="popover"
        fieldLabel={fieldLabel}
        testId={`field-provenance-${provenanceGroupKeyForField(String(field))}`}
      />
    );
  }, [isSpeciesView, selectedCrop, selectedSpeciesCrop]);
  const showVarietyValueLegend = Boolean(!isSpeciesView && selectedCrop?.variety && selectedSpeciesCrop);
  const isSelectedSpeciesPending = isCropSpeciesPending(selectedCrop);
  const isDiscussionWritingDisabled = isSelectedSpeciesPending || isGuestDemo;
  // The backend answers what a re-import would do (same comparison the import
  // endpoint runs before it reports 'unchanged'), so the update action can be
  // disabled up front rather than explaining the no-op in a snackbar after the
  // click. Derived from `selectedCrop`, so a library entry that changes while
  // the page is open — a refetch, an edit, or the row `performImport` writes
  // back — re-enables or re-disables the button on its own.
  const publicActiveCultivationTypes: CultivationType[] = useMemo(() => (selectedCrop
    ? (
      selectedCrop.cultivation_types && selectedCrop.cultivation_types.length > 0
        ? selectedCrop.cultivation_types
        : (
          !isSpeciesView
          && selectedCrop.variety
          && selectedSpeciesCrop?.cultivation_types
          && selectedSpeciesCrop.cultivation_types.length > 0
            ? selectedSpeciesCrop.cultivation_types
            : (
              getPublicFieldValue('cultivation_type', selectedCrop.cultivation_type)
                ? [getPublicFieldValue('cultivation_type', selectedCrop.cultivation_type)]
                : []
            )
        )
    ).filter((item): item is CultivationType => item === 'direct_sowing' || item === 'pre_cultivation')
    : []), [getPublicFieldValue, isSpeciesView, selectedCrop, selectedSpeciesCrop]);
  const publicGrowthDurationTypes = selectedCrop
    ? publicCropGrowthDurationTypes(selectedCrop, isSpeciesView ? null : selectedSpeciesCrop) : [];
  const publicGrowthDurations = selectedCrop ? publicGrowthDurationTypes.map((type) => {
    const field = GROWTH_DURATION_FIELDS[type];
    const labelKey = growthDurationLabelKey(type, publicGrowthDurationTypes);
    return {
      key: field,
      labelKey,
      days: getPublicFieldValue(field, selectedCrop[field]),
      source: getPublicFieldSource(field),
      endAdornment: renderFieldProvenance(field, t(labelKey)),
    };
  }) : [];
  const publicSeedRateRows: CropSeedRateRow[] = useMemo(() => (selectedCrop
    ? (() => {
      const isDirectActive = publicActiveCultivationTypes.includes('direct_sowing');
      const isPreCultivationActive = publicActiveCultivationTypes.includes('pre_cultivation');
      const directValue = getPublicFieldValue('seed_rate_direct_value', selectedCrop.seed_rate_direct_value);
      const directUnit = getPublicFieldValue('seed_rate_direct_unit', selectedCrop.seed_rate_direct_unit);
      const preCultivationValue = getPublicFieldValue('seed_rate_pre_cultivation_value', selectedCrop.seed_rate_pre_cultivation_value);
      const preCultivationUnit = getPublicFieldValue('seed_rate_pre_cultivation_unit', selectedCrop.seed_rate_pre_cultivation_unit);
      const rows: CropSeedRateRow[] = [];

      if (isDirectActive && directValue !== null && directValue !== undefined && directUnit) {
        rows.push({
          method: 'direct_sowing',
          value: directValue,
          unit: directUnit,
          valueSource: getPublicFieldSource('seed_rate_direct_value') ?? getPublicFieldSource('seed_rate_direct_unit'),
        });
      }
      if (isPreCultivationActive && preCultivationValue !== null && preCultivationValue !== undefined && preCultivationUnit) {
        rows.push({
          method: 'pre_cultivation',
          value: preCultivationValue,
          unit: preCultivationUnit,
          valueSource: getPublicFieldSource('seed_rate_pre_cultivation_value') ?? getPublicFieldSource('seed_rate_pre_cultivation_unit'),
        });
      }

      if (rows.length > 0) {
        return rows;
      }

      const seedRateByCultivation = getPublicFieldValue('seed_rate_by_cultivation', selectedCrop.seed_rate_by_cultivation);
      if (seedRateByCultivation && Object.keys(seedRateByCultivation).length > 0) {
        return Object.entries(seedRateByCultivation)
          .filter(([method, payload]) => (
            publicActiveCultivationTypes.includes(method as CultivationType)
            && (method === 'direct_sowing' || method === 'pre_cultivation')
            && payload
            && typeof payload.value === 'number'
            && typeof payload.unit === 'string'
          ))
          .map(([method, payload]) => ({
            method: method as CultivationType,
            value: payload.value,
            unit: payload.unit,
            valueSource: getPublicFieldSource('seed_rate_by_cultivation'),
          }));
      }

      const generalSeedRateValue = getPublicFieldValue('seed_rate_value', selectedCrop.seed_rate_value);
      const generalSeedRateUnit = getPublicFieldValue('seed_rate_unit', selectedCrop.seed_rate_unit);
      if (
        publicActiveCultivationTypes.length > 0
        && generalSeedRateValue !== null
        && generalSeedRateValue !== undefined
        && generalSeedRateUnit
      ) {
        return [{
          method: publicActiveCultivationTypes.includes('direct_sowing') ? 'direct_sowing' : 'pre_cultivation',
          value: generalSeedRateValue,
          unit: generalSeedRateUnit,
          valueSource: getPublicFieldSource('seed_rate_value') ?? getPublicFieldSource('seed_rate_unit'),
        }];
      }

      return [];
    })()
    : []), [getPublicFieldSource, getPublicFieldValue, publicActiveCultivationTypes, selectedCrop]);
  // Localized species name for the selected entry.
  const selectedCropName = useMemo(
    () => (selectedCrop
      ? getPublicCropName(selectedCrop, language, t('library.translation.missingName'))
      : { text: '', languageCode: null, isFallback: false }),
    [language, selectedCrop, t],
  );
  const selectedCropDescription = useMemo(
    () => (selectedCrop
      ? getPublicCropDescription(selectedCrop, language)
      : { text: '', languageCode: null, isFallback: false }),
    [language, selectedCrop],
  );
  const currentLanguageCode = normalizeLanguageTag(language) ?? 'de';
  const selectedCropOriginalLanguageCode = selectedCrop
    ? getPublicCropOriginalLanguageCode(selectedCrop, currentLanguageCode)
    : currentLanguageCode;
  const originalDescriptionDraft = selectedCrop
    ? descriptionDrafts[selectedCropOriginalLanguageCode] ?? ''
    : '';
  const currentDescriptionDraft = selectedCrop
    ? descriptionDrafts[currentLanguageCode] ?? ''
    : '';
  const hasDescriptionDraftChanges = useMemo(() => {
    if (!selectedCrop) {
      return false;
    }
    const initialDrafts = buildPublicCropDescriptionDrafts(selectedCrop);
    const originalChanged = (descriptionDrafts[selectedCropOriginalLanguageCode] ?? '')
      !== (initialDrafts[selectedCropOriginalLanguageCode] ?? '');
    const currentChanged = currentLanguageCode !== selectedCropOriginalLanguageCode
      && (descriptionDrafts[currentLanguageCode] ?? '') !== (initialDrafts[currentLanguageCode] ?? '');
    return originalChanged || currentChanged;
  }, [currentLanguageCode, descriptionDrafts, selectedCrop, selectedCropOriginalLanguageCode]);
  const selectedTopic = useMemo(
    () => topics.find((topic) => topic.id === selectedTopicId) ?? null,
    [selectedTopicId, topics],
  );
  const threadCommentTree = useMemo(() => buildThreadCommentTree(comments), [comments]);

  const registerReplyActionRef = useCallback((commentId: number, element: HTMLButtonElement | null): void => {
    if (element) {
      replyActionRefs.current.set(commentId, element);
      return;
    }
    replyActionRefs.current.delete(commentId);
  }, []);

  const registerCommentRef = useCallback((commentId: number, element: HTMLDivElement | null): void => {
    if (element) {
      commentRefs.current.set(commentId, element);
      return;
    }
    commentRefs.current.delete(commentId);
  }, []);

  const focusReplyAction = useCallback((commentId: number): void => {
    window.setTimeout(() => {
      replyActionRefs.current.get(commentId)?.focus();
    }, 0);
  }, []);

  const ensureDiscardableCommentDraft = useCallback((nextCommentId: number | null): boolean => {
    const hasActiveDraft = (replyTo !== null || editingCommentId !== null) && commentBody.trim().length > 0;
    const keepsCurrentTarget = nextCommentId !== null && (replyTo === nextCommentId || editingCommentId === nextCommentId);
    if (!hasActiveDraft || keepsCurrentTarget) {
      return true;
    }
    return window.confirm(t('library.page.discussion.discardDraftConfirm'));
  }, [commentBody, editingCommentId, replyTo, t]);

  const focusActiveCommentForm = useCallback((): void => {
    window.setTimeout(() => {
      activeCommentFormInputRef.current?.focus();
    }, 0);
  }, []);

  const goToRelativeCrop = useCallback((direction: 'next' | 'previous') => {
    if (selectedCropId === null) {
      return;
    }

    // Walk the entries in the order the list shows them, not in load order.
    const ordered = publicCropHierarchyItems.flatMap((item) => (item.crop ? [item.crop] : []));
    const currentIndex = ordered.findIndex((crop) => crop.id === selectedCropId);
    if (currentIndex === -1) {
      return;
    }

    const delta = direction === 'next' ? 1 : -1;
    const nextIndex = (currentIndex + delta + ordered.length) % ordered.length;
    const nextCrop = ordered[nextIndex];
    if (nextCrop) {
      updateSelectedCropId(nextCrop.id);
    }
  }, [publicCropHierarchyItems, selectedCropId, updateSelectedCropId]);

  useCommandContextTag('publicCropLibrary');

  useEffect(() => {
    selectedCropIdRef.current = selectedCropId;
  }, [selectedCropId]);

  useEffect(() => {
    if (pendingNavigationCropIdRef.current !== undefined) {
      if (pendingNavigationCropIdRef.current === selectedCropIdFromUrl) {
        // Our own navigate() just landed — selectedCropId was already set
        // optimistically when it was issued, so there's nothing left to sync.
        pendingNavigationCropIdRef.current = undefined;
        return;
      }
      // Our own navigate() is still resolving; the URL hasn't caught up with
      // it yet. Leave selectedCropId alone (including when deselecting to
      // `null`) instead of reading a stale URL or storage entry as
      // authoritative and snapping selection back.
      return;
    }

    if (selectedCropIdFromUrl !== null) {
      if (selectedCropId !== selectedCropIdFromUrl) {
        setSelectedCropId(selectedCropIdFromUrl);
        selectedCropIdRef.current = selectedCropIdFromUrl;
        setUnavailableEntry(null);
      }
      return;
    }

    if (!hasExplicitLibraryState) {
      const savedViewState = getStoredPublicCropLibraryViewState();
      if (savedViewState) {
        if (selectedCropId !== savedViewState.cropId) {
          setSelectedCropId(savedViewState.cropId);
          selectedCropIdRef.current = savedViewState.cropId;
          window.localStorage.setItem(SELECTED_PUBLIC_CROP_STORAGE_KEY, String(savedViewState.cropId));
        }
        if (handedOverQuery === null) {
          if (query !== savedViewState.query) {
            setQuery(savedViewState.query);
          }
          cropListScrollTopRef.current = savedViewState.listScrollTop;
        }
        pendingNavigationCropIdRef.current = savedViewState.cropId;
        navigateToLibraryState({
          cropId: savedViewState.cropId,
          tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM[savedViewState.tab],
          discussionId: savedViewState.tab === 'discussion' ? savedViewState.discussionId : null,
          replace: true,
        });
        return;
      }
    }

    const storedCropId = getStoredPublicCropId();
    if (storedCropId !== null) {
      if (selectedCropId !== storedCropId) {
        setSelectedCropId(storedCropId);
        selectedCropIdRef.current = storedCropId;
      }
      pendingNavigationCropIdRef.current = storedCropId;
      navigateToLibraryState({
        cropId: storedCropId,
        tab: activeTabRef.current,
        discussionId: null,
        replace: true,
      });
      return;
    }

    if (hasExplicitLibraryState || searchParams.has('q')) {
      // Stale or malformed library params without a valid cropId (e.g. ?tab=discussion
      // or ?cropId=abc), or a handed-over ?q= already in the field: drop them once.
      pendingNavigationCropIdRef.current = null;
      navigateToLibraryState({ cropId: null, replace: true });
    }
  }, [handedOverQuery, hasExplicitLibraryState, navigateToLibraryState, query, searchParams, selectedCropId, selectedCropIdFromUrl]);

  useEffect(() => {
    if (!hasExplicitLibraryState || selectedCrop === null) {
      return;
    }
    window.localStorage.setItem(SELECTED_PUBLIC_CROP_STORAGE_KEY, String(selectedCrop.id));
    persistViewState();
  }, [hasExplicitLibraryState, persistViewState, selectedCrop]);

  useEffect(() => {
    if (loadStatus !== 'success' || selectedCropId === null || crops.length === 0) {
      return;
    }

    const savedViewState = getStoredPublicCropLibraryViewState();
    if (!savedViewState || savedViewState.cropId !== selectedCropId) {
      return;
    }

    cropListScrollTopRef.current = savedViewState.listScrollTop;
    window.setTimeout(() => {
      if (cropListRef.current) {
        cropListRef.current.scrollTop = savedViewState.listScrollTop;
      }
    }, 0);
  }, [crops.length, loadStatus, selectedCropId]);

  const upsertCropInList = useCallback((updatedCrop: PublicCrop): void => {
    cropListRequestIdRef.current += 1;
    savedCropsRef.current.set(updatedCrop.id, updatedCrop);
    setLoadError('');
    setLoadStatus('success');
    setCrops((current) => {
      const existingIndex = current.findIndex((crop) => crop.id === updatedCrop.id);
      if (existingIndex === -1) {
        return [updatedCrop, ...current];
      }
      const next = [...current];
      next[existingIndex] = updatedCrop;
      return next;
    });
  }, []);

  const loadCrops = useCallback(async (
    { preserveExisting = false }: { preserveExisting?: boolean } = {},
  ): Promise<void> => {
    const requestId = cropListRequestIdRef.current + 1;
    cropListRequestIdRef.current = requestId;
    setLoadStatus(preserveExisting ? 'success' : 'loading');
    setLoadError('');
    try {
      const response = await publicCropAPI.listAll();
      let results = response.results;
      const currentSelectedCropId = selectedCropIdRef.current;
      if (currentSelectedCropId !== null && !results.some((crop) => crop.id === currentSelectedCropId)) {
        try {
          const selectedCropResponse = await publicCropAPI.get(currentSelectedCropId);
          results = [selectedCropResponse.data, ...results];
        } catch (error) {
          if (requestId !== cropListRequestIdRef.current) {
            return;
          }
          const entryUnavailable = isEntryUnavailableError(error);
          if (preserveExisting && !entryUnavailable) throw error;
          if (entryUnavailable) {
            setUnavailableEntry(parseUnavailablePublicCropNotice(currentSelectedCropId, error));
          }
          updateSelectedCropId(null, { replace: true, preserveUnavailableNotice: entryUnavailable });
        }
      }
      if (requestId !== cropListRequestIdRef.current) {
        return;
      }
      setCrops(applySavedCrops(results, savedCropsRef.current));
      setLoadStatus('success');
    } catch {
      if (requestId !== cropListRequestIdRef.current) {
        return;
      }
      setLoadError(t('library.loadError'));
      if (preserveExisting) {
        setLoadStatus('success');
      } else {
        setCrops([]);
        updateSelectedCropId(null, { replace: true });
        setLoadStatus('error');
      }
    }
  }, [t, updateSelectedCropId]);

  useEffect(() => {
    void loadCrops();
  }, [loadCrops]);

  useEffect(() => {
    if (loadStatus !== 'success' || selectedCropId === null || selectedCrop !== null) {
      missingCropCheckRef.current = null;
      return;
    }
    if (missingCropCheckRef.current === selectedCropId) {
      return;
    }
    missingCropCheckRef.current = selectedCropId;
    const targetCropId = selectedCropId;
    let cancelled = false;
    publicCropAPI.get(targetCropId)
      .then((response) => {
        if (cancelled || selectedCropIdRef.current !== targetCropId) {
          return;
        }
        missingCropCheckRef.current = null;
        upsertCropInList(response.data);
      })
      .catch((error) => {
        if (cancelled || selectedCropIdRef.current !== targetCropId) {
          return;
        }
        missingCropCheckRef.current = null;
        const entryUnavailable = isEntryUnavailableError(error);
        if (entryUnavailable) {
          setUnavailableEntry(parseUnavailablePublicCropNotice(targetCropId, error));
        }
        updateSelectedCropId(null, { replace: true, preserveUnavailableNotice: entryUnavailable });
      });
    return () => {
      cancelled = true;
    };
  }, [loadStatus, selectedCrop, selectedCropId, updateSelectedCropId, upsertCropInList]);

  useEffect(() => {
    setCommentBody('');
    setTopicTitle('');
    setNewTopicOpen(false);
    setEditDialogOpen(false);
    setTranslationDialogOpen(false);
    setRangeMenuAnchor(null);
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentBody('');
    setCommentActionMenu(null);
  }, [selectedCropId]);

  useEffect(() => {
    if (!selectedCrop) {
      setDescriptionDrafts({});
      return;
    }
    setDescriptionDrafts(buildPublicCropDescriptionDrafts(selectedCrop));
  }, [selectedCrop]);

  useEffect(() => {
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentActionMenu(null);
    if (selectedTopicId !== null) {
      setNewTopicOpen(false);
      setTopicTitle('');
      setTopicRevision(undefined);
    }
  }, [selectedTopicId]);

  useEffect(() => {
    if (replyTo !== null || editingCommentId !== null) {
      focusActiveCommentForm();
    }
  }, [editingCommentId, focusActiveCommentForm, replyTo]);

  useEffect(() => {
    if (newTopicOpen) {
      window.setTimeout(() => {
        newTopicTitleInputRef.current?.focus();
      }, 0);
    }
  }, [newTopicOpen]);

  useEffect(() => {
    if (pendingFocusCommentId === null) {
      return;
    }
    const commentElement = commentRefs.current.get(pendingFocusCommentId);
    if (commentElement) {
      commentElement.focus();
      setPendingFocusCommentId(null);
    }
  }, [comments, pendingFocusCommentId]);

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
  };

  const markProjectImport = useCallback((publicCropId: number, importedCrop: Crop) => {
    // Discard pre-import responses and show the resolved link immediately.
    cropListRequestIdRef.current += 1;
    setCrops(current => current.map(crop => {
      if (crop.id !== publicCropId) return crop;
      const updated = withProjectImportStatus(crop, importedCrop);
      savedCropsRef.current.set(crop.id, updated);
      return updated;
    }));
  }, []);

  const performImport = useCallback(async (
    publicCropId: number,
    name: string,
    mode?: 'update' | 'new',
    newEntry?: PublicCrop,
    targetCropId?: number,
  ): Promise<void> => {
    if (importInFlight.current) return;
    importInFlight.current = true;
    setImportingId(publicCropId);
    let expectedProjectId = 0;
    try {
      if (newEntry) {
        expectedProjectId = Number(window.localStorage.getItem('activeProjectId'));
        if (!Number.isInteger(expectedProjectId) || expectedProjectId <= 0) {
          showGlobalSnackbar({ message: t('library.importProjectChanged'), severity: 'error' });
          return;
        }
        const preview = await publicCropAPI.importPreview(publicCropId);
        if (Number(window.localStorage.getItem('activeProjectId')) !== expectedProjectId) {
          showGlobalSnackbar({ message: t('library.importProjectChanged'), severity: 'error' });
          return;
        }
        if (preview.data.candidates.length) {
          setLinkImport({ publicCrop: newEntry, candidates: preview.data.candidates });
          return;
        }
      }
      const response = newEntry
        ? await publicCropAPI.importToProject(publicCropId, undefined, {
          linkToLibrary: true, baseVersion: newEntry.version, expectedProjectId,
        })
        : targetCropId !== undefined
          ? await publicCropAPI.importToProject(publicCropId, mode, { targetCropId })
          : await publicCropAPI.importToProject(publicCropId, mode);
      if (newEntry && Number(window.localStorage.getItem('activeProjectId')) !== expectedProjectId) {
        showGlobalSnackbar({ message: t('library.importProjectChanged'), severity: 'error' });
        return;
      }
      const importedCrop = response.data.crop;
      markProjectImport(publicCropId, importedCrop);
      if (newEntry) await loadCrops({ preserveExisting: true });
      if (mode === 'update') {
        showGlobalSnackbar({ message: t('library.importUpdatedForced', { name }), severity: 'success' });
      } else if (mode === 'new') {
        showGlobalSnackbar({ message: t('library.importedAsNew', { name }), severity: 'success' });
      } else if (response.data.operation === 'unchanged') {
        // The project copy may have caught up since this page last fetched it.
        showGlobalSnackbar({ message: t('library.importUnchanged', { name }), severity: 'info' });
      } else if (response.data.operation === 'updated') {
        showGlobalSnackbar({ message: t('library.importUpdated', { name }), severity: 'success' });
      } else {
        showGlobalSnackbar({ message: t('library.importSuccess', { name }), severity: 'success' });
      }
      setImportConflict(null);
    } catch (error) {
      const code = extractApiErrorCode(error);
      const ceiling = dataCeilingMessage(error, t);
      if (ceiling || code === 'public_crop_import_project_changed') {
        showGlobalSnackbar({ message: ceiling ?? t('library.importProjectChanged'), severity: 'error' });
        return;
      }
      if (code === 'crop_species_retired') {
        showGlobalSnackbar({ message: t('library.importSpeciesRetired', { name }), severity: 'error' });
        return;
      }
      if (newEntry && (code === 'existing_crop_requires_link' || code === 'duplicate_general_crop')) {
        showGlobalSnackbar({ message: t('library.importMatchChanged'), severity: 'error' });
        return;
      }
      if (code === 'multiple_linked_crops') {
        showGlobalSnackbar({ message: t('library.importMultipleLinked', { name }), severity: 'error' });
        return;
      }
      if (code === 'target_crop_not_linked') {
        setImportConflict(null);
        showGlobalSnackbar({ message: t('library.importError'), severity: 'error' });
        return;
      }
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        const conflict = error.response.data as ImportPublicCropConfirmationRequiredError | undefined;
        if (conflict?.code === 'import_requires_confirmation') {
          setImportConflict({
            publicCropId,
            name,
            existingCropId: conflict.existing_crop_id,
            allowNew: conflict.can_import_as_new !== false,
            varietyChange: conflict.variety_changed
              ? { from: conflict.existing_variety ?? '', to: conflict.public_variety ?? '' }
              : null,
          });
          return;
        }
      }
      showGlobalSnackbar({ message: t('library.importError'), severity: 'error' });
    } finally {
      importInFlight.current = false;
      setImportingId(null);
    }
  }, [loadCrops, markProjectImport, t]);

  const [varietyImport, setVarietyImport] = useState<PublicCrop | null>(null);

  const importSelectedEntry = useCallback(async (): Promise<void> => {
    if (!selectedCrop) return;
    await performImport(selectedCrop.id, getCropTitle(selectedCrop, t, language),
      undefined, selectedCrop.project_import_status ? undefined : selectedCrop);
  }, [language, performImport, selectedCrop, t]);

  const handleImport = useCallback(async (): Promise<void> => {
    if (!selectedCrop || !primaryImport) return;
    if (primaryImport === 'varieties' || (primaryImport === 'culture' && Boolean(varietyCounts?.total))) {
      setVarietyImport(selectedCrop);
      return;
    }
    await importSelectedEntry();
  }, [importSelectedEntry, primaryImport, selectedCrop, setVarietyImport, varietyCounts?.total]);

  const closeImportConflictDialog = useCallback((): void => {
    if (importingId !== null) {
      return;
    }
    setImportConflict(null);
  }, [importingId]);

  const handleImportConflictUpdate = useCallback((): void => {
    if (!importConflict) {
      return;
    }
    void performImport(
      importConflict.publicCropId,
      importConflict.name,
      'update',
      undefined,
      importConflict.existingCropId,
    );
  }, [importConflict, performImport]);

  const handleImportConflictNew = useCallback((): void => {
    if (!importConflict) {
      return;
    }
    void performImport(importConflict.publicCropId, importConflict.name, 'new');
  }, [importConflict, performImport]);

  const openEditDialog = useCallback((): void => {
    if (!selectedCrop || blockInGuestDemo('cropLibraryEdit') || !canModeratePublicLibrary) {
      return;
    }
    setDescriptionDrafts(buildPublicCropDescriptionDrafts(selectedCrop));
    setEditDialogOpen(true);
  }, [blockInGuestDemo, canModeratePublicLibrary, selectedCrop]);

  const closeEditDialog = (): void => {
    setEditDialogOpen(false);
    if (savedSpeciesEppo !== null) {
      setSavedSpeciesEppo(null);
      void loadCrops({ preserveExisting: true });
    }
  };

  const openTranslationDialog = useCallback((): void => {
    if (!selectedCrop) {
      return;
    }
    setTranslationDialogOpen(true);
  }, [selectedCrop]);

  const closeTranslationDialog = (): void => {
    setTranslationDialogOpen(false);
  };

  useEffect(() => {
    if (removeFocusRequest === 0) return;
    focusFirstInvalidField([findFirstInvalidControl(removeReasonFieldRef.current)]);
  }, [removeFocusRequest]);

  const openRemoveDialog = useCallback((): void => {
    if (!selectedCrop || blockInGuestDemo('cropLibraryEdit')) {
      return;
    }
    setRemoveDialogIsOwn(isOwnPublicCrop);
    setRemoveDialogCropName(getCropTitle(selectedCrop, t, language));
    setRemoveReason('');
    setRemoveReasonError(false);
    setRemoveDialogOpen(true);
  }, [blockInGuestDemo, isOwnPublicCrop, language, selectedCrop, t]);

  const closeRemoveDialog = (): void => {
    if (removing) {
      return;
    }
    setRemoveDialogOpen(false);
    setRemoveReason('');
    setRemoveReasonError(false);
  };

  const handleConfirmRemove = async (): Promise<void> => {
    if (!selectedCrop || removing || removingRef.current) {
      return;
    }
    if (!isOwnPublicCrop && !removeReason) {
      setRemoveReasonError(true);
      setRemoveFocusRequest((count) => count + 1);
      return;
    }
    const targetCrop = selectedCrop;
    const withdrawingOwnEntry = isOwnPublicCrop;
    removingRef.current = true;
    setRemoving(true);
    try {
      await publicCropAPI.remove(
        targetCrop.id,
        withdrawingOwnEntry ? undefined : (removeReason || undefined),
      );
      savedCropsRef.current.delete(targetCrop.id);
      showGlobalSnackbar({
        message: t(withdrawingOwnEntry ? 'library.withdrawSuccess' : 'library.removeSuccess', {
          name: getCropTitle(targetCrop, t, language),
        }),
        severity: 'success',
      });
      setRemoveDialogOpen(false);
      setRemoveReason('');
      setRemoveReasonError(false);
      updateSelectedCropId(null, { replace: true });
      await loadCrops();
    } catch {
      showGlobalSnackbar({
        message: t(withdrawingOwnEntry ? 'library.withdrawError' : 'library.removeError'),
        severity: 'error',
      });
    } finally {
      removingRef.current = false;
      setRemoving(false);
    }
  };

  const handleRestoreUnavailableEntry = useCallback(async (): Promise<void> => {
    if (!unavailableEntry || !unavailableEntry.canRestore || restoringUnavailableEntry) {
      return;
    }
    setRestoringUnavailableEntry(true);
    try {
      const response = await publicCropAPI.restore(unavailableEntry.cropId);
      const restoredCrop = response.data;
      setUnavailableEntry(null);
      upsertCropInList(restoredCrop);
      updateSelectedCropId(restoredCrop.id, { replace: true });
      showGlobalSnackbar({
        message: t('library.moderation.removed.restoreSuccess', {
          name: getCropTitle(restoredCrop, t, language),
        }),
        severity: 'success',
      });
      void loadCrops({ preserveExisting: true });
    } catch (error) {
      showGlobalSnackbar({ message: t(publicCropRestoreErrorKey(error)), severity: 'error' });
    } finally {
      setRestoringUnavailableEntry(false);
    }
  }, [language, loadCrops, restoringUnavailableEntry, t, unavailableEntry, updateSelectedCropId, upsertCropInList]);

  const openRelinkSpeciesDialog = useCallback((): void => {
    if (!selectedCrop) {
      return;
    }
    setRelinkSpeciesDialogOpen(true);
  }, [selectedCrop]);

  const openModeration = useCallback((): void => {
    navigate('/app/public-library-moderation');
  }, [navigate]);

  const openProvenanceDialog = useCallback((): void => {
    if (!selectedCrop || !canModeratePublicLibrary) return;
    setProvenanceDialogOpen(true);
  }, [canModeratePublicLibrary, selectedCrop]);

  const showMyContributionsAction = Boolean(user) && !isGuestDemo && !isContributionsView;
  const topbarContextActions = useMemo<TopbarContextAction[]>(() => [
    ...(showMyContributionsAction ? [{
      id: 'public-crop-library-my-contributions',
      label: t('library.page.myContributions.open'),
      onClick: openMyContributions,
      appearance: 'standard' as const,
    }] : []),
    ...(canModeratePublicLibrary
      ? [
        {
          id: 'public-crop-library-moderation',
          label: t('library.page.moderation.open'),
          ariaLabel: pendingModerationCount > 0
            ? t('library.page.moderation.openWithPending', { count: pendingModerationCount })
            : t('library.page.moderation.open'),
          onClick: openModeration,
          appearance: 'standard' as const,
          badgeContent: pendingModerationCount,
          menuActions: [
            {
              id: 'public-crop-library-moderation-queue',
              label: t('library.moderation.title'),
              onClick: openModeration,
            },
            ...(selectedCrop?.status === 'published' ? [{
              id: 'public-crop-library-provenance',
              label: t('library.provenance.manageAction'),
              onClick: openProvenanceDialog,
            }] : []),
            // Correcting the mapping only means anything while the entry is
            // actually in the library; the backend rejects the rest anyway.
            ...(selectedCrop?.status === 'published' ? [{
              id: 'public-crop-library-relink-species',
              label: t('library.relinkSpecies.action'),
              onClick: openRelinkSpeciesDialog,
            }] : []),
            // Contributors (including moderators on their own entries) withdraw
            // via the entry's "More actions" menu so the action is reachable
            // without moderator rights and never appears twice.
            ...(selectedCrop && !isOwnPublicCrop && canEditPublicCrop ? [{
              id: 'public-crop-library-remove',
              label: t('library.removeAction'),
              onClick: openRemoveDialog,
              destructive: true,
            }] : []),
          ],
        },
      ]
      : []),
  ], [canEditPublicCrop, canModeratePublicLibrary, isOwnPublicCrop, openModeration, openMyContributions, showMyContributionsAction, openProvenanceDialog, openRelinkSpeciesDialog, openRemoveDialog, pendingModerationCount, selectedCrop, t]);

  useTopbarContextActions(setTopbarContextActions, topbarContextActions);

  // `focusSearch` reads searchInputRef.current in its body, and the rule cannot
  // see into the imported spec factory to know the callback is only stored, not
  // invoked, so it assumes the ref could be read during render. The ref is only
  // ever touched when the command runs.
  const commandSpecs = useMemo(() => (
    // eslint-disable-next-line react-hooks/refs
    createPublicCropLibraryCommandSpecs({
      t,
      crops,
      focusSearch,
      goToRelativeCrop,
      handleImport: () => void handleImport(),
      openEditDialog,
      canEdit: !directEditDisabledReason,
      selectedCrop,
      importAction: primaryImport,
      importing: importingId !== null || isSelectedSpeciesPending || Boolean(varietyImport),
    })
  ), [crops, directEditDisabledReason, focusSearch, goToRelativeCrop, handleImport, importingId, isSelectedSpeciesPending, openEditDialog, primaryImport, selectedCrop, t, varietyImport]);

  useRegisterCommands('public-crop-library-page', commandSpecs);

  const handleProvenanceSaved = (updated: PublicCrop): void => {
    upsertCropInList(updated);
    showGlobalSnackbar({ message: t('library.provenance.dialog.saveSuccess'), severity: 'success' });
  };

  const handleSpeciesRelinked = async (
    result: PublicCropSpeciesRelinkResponse,
    speciesLabel: string,
  ): Promise<void> => {
    setRelinkSpeciesDialogOpen(false);
    const name = getCropTitle(result.crop, t, language);
    if (result.relink_status === 'pending_species_proposal') {
      // Nothing moved yet: the entry keeps its current species until a
      // moderator approves the proposed one, which then completes the relink.
      showGlobalSnackbar({
        message: t('library.relinkSpecies.proposalSuccess', { name, species: speciesLabel }),
        severity: 'info',
      });
      return;
    }
    upsertCropInList(result.crop);
    showGlobalSnackbar({
      message: t('library.relinkSpecies.success', { name, species: speciesLabel }),
      severity: 'success',
    });
    await loadCrops();
  };

  const handleTranslationDialogSaved = async (): Promise<void> => {
    if (!selectedCrop) {
      return;
    }
    const response = await publicCropAPI.get(selectedCrop.id);
    upsertCropInList(response.data);
    showGlobalSnackbar({ message: t('library.translation.saveSuccess'), severity: 'success' });
  };

  const handleEditSave = async (
    draft: Crop,
    _firstVariety?: unknown,
    companions?: CompanionFormRow[],
  ): Promise<void> => {
    if (!selectedCrop || !editFormCrop) {
      return;
    }
    try {
      const initialDrafts = buildPublicCropDescriptionDrafts(selectedCrop);
      const changes = buildPublicCropEditChanges(
        { ...editFormCrop, notes: initialDrafts[selectedCropOriginalLanguageCode] ?? '' },
        { ...draft, notes: descriptionDrafts[selectedCropOriginalLanguageCode] ?? '' },
        selectedCrop.version,
        measurements,
      );
      if (companions) changes.companions = formRowsToLibraryItems(companions);

      const currentTranslationChanged = currentLanguageCode !== selectedCropOriginalLanguageCode
        && (descriptionDrafts[currentLanguageCode] ?? '') !== (initialDrafts[currentLanguageCode] ?? '');
      let updatedCrop: PublicCrop | undefined;
      if (currentTranslationChanged) {
        await publicCropAPI.updateTranslations(selectedCrop.id, {
          [currentLanguageCode]: descriptionDrafts[currentLanguageCode] ?? '',
        });
        updatedCrop = (await publicCropAPI.get(selectedCrop.id)).data;
      }

      let message = t('library.page.edit.success');
      if (Object.keys(changes).length > 0) {
        const { data } = await publicCropAPI.update(selectedCrop.id, {
          ...changes, base_version: selectedCrop.version,
        });
        if ('outcome' in data) {
          const outcome = (data as { outcome?: string }).outcome;
          if (outcome === 'updated') message = t('library.sync.proposalUpdated');
          else if (outcome === 'unchanged') message = t('library.sync.proposalUnchanged');
          else if (outcome === 'withdrawn') message = t('library.sync.proposalWithdrawn');
          else if (outcome === 'no_op') message = t('library.sync.proposalNoOp');
          else message = t('library.libraryAction.proposalPendingTooltip');
        } else if ('proposed_data' in data) {
          message = t('library.libraryAction.proposalPendingTooltip');
        } else {
          updatedCrop = data;
        }
      }
      if (updatedCrop) upsertCropInList(updatedCrop);
      closeEditDialog();
      await reloadCollaboration(selectedCrop.id);
      showGlobalSnackbar({ message, severity: 'success' });
    } catch (error) {
      if (
        axios.isAxiosError(error)
        && error.response?.status === 409
        && (error.response.data as { code?: string } | undefined)?.code === 'public_crop_variety_conflict'
      ) {
        showGlobalSnackbar({ message: t('form.varietyConflict'), severity: 'error' });
        return;
      }
      if (extractApiErrorCode(error) === LIBRARY_EDITOR_MODERATOR_REQUIRED_CODE) {
        showGlobalSnackbar({ message: t('library.page.edit.moderatorsOnly'), severity: 'error' });
        return;
      }
      showGlobalSnackbar({ message: t('library.page.edit.error'), severity: 'error' });
    }
  };

  const handleRevertVersion = async (version: number): Promise<void> => {
    if (!selectedCrop) {
      return;
    }
    setRevertingVersion(version);
    try {
      const response = await publicCropAPI.revert(selectedCrop.id, {
        version,
        base_version: selectedCrop.version,
      });
      if ('proposed_data' in response.data) {
        await reloadCollaboration(selectedCrop.id);
        showGlobalSnackbar({ message: t('library.page.versions.revertQueued'), severity: 'success' });
        return;
      }
      upsertCropInList(response.data);
      await reloadCollaboration(response.data.id);
      showGlobalSnackbar({ message: t('library.page.versions.revertSuccess'), severity: 'success' });
    } catch {
      showGlobalSnackbar({ message: t('library.page.versions.revertError'), severity: 'error' });
    } finally {
      setRevertingVersion(null);
    }
  };

  const handleCommentSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!selectedCrop || submittingComment || submittingCommentRef.current || isDiscussionWritingDisabled) {
      return;
    }
    if (!selectedTopicId) {
      const titleMissing = !topicTitle.trim();
      const bodyMissing = !commentBody.trim();
      if (titleMissing || bodyMissing) {
        setNewTopicErrors({ title: titleMissing, body: bodyMissing });
        focusFirstInvalidField([
          titleMissing && { focusTarget: newTopicTitleInputRef.current, scrollTarget: newTopicTitleContainerRef.current },
          bodyMissing && { focusTarget: newTopicBodyInputRef.current, scrollTarget: newTopicBodyContainerRef.current },
        ]);
        return;
      }
      setNewTopicErrors({ title: false, body: false });
    } else if (!commentBody.trim()) {
      return;
    }
    submittingCommentRef.current = true;
    setSubmittingComment(true);
    try {
      if (selectedTopicId) {
        if (editingCommentId) {
          const updatedComment = await publicCropAPI.updateDiscussionComment(selectedCrop.id, editingCommentId, commentBody.trim());
          setPendingFocusCommentId(updatedComment.data.id);
        } else {
          const createdComment = await publicCropAPI.createDiscussionComment(selectedCrop.id, selectedTopicId, commentBody.trim(), replyTo ?? undefined);
          setPendingFocusCommentId(createdComment.data.id);
        }
        await refreshComments();
      } else {
        const createdTopic = await publicCropAPI.createDiscussionTopic(selectedCrop.id, { title: topicTitle.trim(), body: commentBody.trim(), revision: topicRevision });
        await applyCreatedTopic(createdTopic.data);
        navigateToLibraryState({
          cropId: selectedCrop.id,
          tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
          discussionId: createdTopic.data.id,
          replace: false,
        });
        setNewTopicOpen(false);
        setTopicTitle('');
        setNewTopicErrors({ title: false, body: false });
        setTopicRevision(undefined);
      }
      setCommentBody('');
      setReplyTo(null);
      setEditingCommentId(null);
      showGlobalSnackbar({ message: t('library.page.discussion.commentSuccess'), severity: 'success' });
    } catch {
      showGlobalSnackbar({ message: t('library.page.discussion.commentError'), severity: 'error' });
    } finally {
      submittingCommentRef.current = false;
      setSubmittingComment(false);
    }
  };

  const openTopic = (topicId: number): void => {
    if (!selectedCrop) return;
    if (!ensureDiscardableCommentDraft(null)) {
      return;
    }
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentBody('');
    navigateToLibraryState({
      cropId: selectedCrop.id,
      tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
      discussionId: topicId,
      replace: false,
    });
  };

  const startDiscussionForVersion = (revision: PublicCropRevision): void => {
    if (selectedCrop) {
      navigateToLibraryState({
        cropId: selectedCrop.id,
        tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
        discussionId: null,
        replace: false,
      });
    }
    setNewTopicErrors({ title: false, body: false });
    setNewTopicOpen(true);
    setTopicRevision(revision.id);
  };

  const openNewTopicForm = (): void => {
    setNewTopicErrors({ title: false, body: false });
    setNewTopicOpen(true);
    setTopicRevision(undefined);
  };

  const handleTabChange = (_event: unknown, value: number): void => {
    if (!selectedCrop) {
      return;
    }
    navigateToLibraryState({
      cropId: selectedCrop.id,
      tab: value,
      discussionId: null,
      replace: false,
    });
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentBody('');
    setCommentActionMenu(null);
    setRangeMenuAnchor(null);
    if (value !== PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion) {
      setNewTopicOpen(false);
      setTopicTitle('');
      setNewTopicErrors({ title: false, body: false });
      setTopicRevision(undefined);
    }
  };

  const cancelNewTopicForm = (): void => {
    setNewTopicOpen(false);
    setTopicTitle('');
    setCommentBody('');
    setNewTopicErrors({ title: false, body: false });
    setTopicRevision(undefined);
    window.setTimeout(() => {
      newTopicButtonRef.current?.focus();
    }, 0);
  };

  const deleteComment = async (commentId: number): Promise<void> => {
    if (!selectedCrop || !selectedTopicId) return;
    try {
      await publicCropAPI.deleteDiscussionComment(selectedCrop.id, commentId);
      const remainingTopics = await refreshTopicsAndComments();
      if (!remainingTopics.some((topic) => topic.id === selectedTopicId)) {
        navigateToLibraryState({
          cropId: selectedCrop.id,
          tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
          discussionId: null,
          replace: true,
        });
      }
    } catch {
      showGlobalSnackbar({ message: t('library.page.discussion.commentError'), severity: 'error' });
    }
  };

  const showRootDeleteBlockedMessage = (): void => {
    showGlobalSnackbar({ message: t('library.page.discussion.rootDeleteBlocked'), severity: 'error' });
  };

  const startReply = (commentId: number): void => {
    if (!ensureDiscardableCommentDraft(commentId)) {
      return;
    }
    setReplyTo(commentId);
    setEditingCommentId(null);
    setCommentBody('');
  };

  const startEdit = (comment: PublicCropDiscussionComment): void => {
    if (!ensureDiscardableCommentDraft(comment.id)) {
      return;
    }
    setEditingCommentId(comment.id);
    setReplyTo(null);
    setCommentBody(comment.body);
  };

  const cancelActiveCommentForm = (): void => {
    const focusCommentId = replyTo ?? editingCommentId;
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentBody('');
    if (focusCommentId !== null) {
      focusReplyAction(focusCommentId);
    }
  };

  const closeSelectedTopic = (): void => {
    if (!ensureDiscardableCommentDraft(null)) {
      return;
    }
    clearComments();
    setReplyTo(null);
    setEditingCommentId(null);
    setCommentBody('');
    navigateToLibraryState({
      cropId: selectedCropId,
      tab: PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion,
      discussionId: null,
      replace: false,
    });
  };

  const libraryCardSx = {
    borderRadius: 1,
    border: '1px solid',
    borderColor: 'divider',
    boxShadow: 3,
    overflow: 'hidden',
    bgcolor: 'background.paper',
  } as const;

  // Memoized so unrelated re-renders elsewhere on this page (typing in the
  // search box, opening a discussion, etc.) don't force DetailPageActions —
  // and every MUI Button/Emotion style inside it — to re-render from a fresh
  // primaryActions array on every keystroke. DetailPageActions is wrapped in
  // React.memo, so this only re-renders when one of the values below
  // actually changes.
  const cropActions = useMemo(() => (selectedCrop ? (
    <DetailPageActions
      compact={useCompactLibraryLayout}
      suppressTooltips={Boolean(varietyImport)}
      overflowLabel={hasOverflowMenuActions ? t('buttons.moreActions') : undefined}
      onOpenOverflow={event => setRangeMenuAnchor(event.currentTarget)}
      primaryActions={[
        {
          label: t('library.page.edit.open'),
          icon: <EditOutlinedIcon fontSize="small" />,
          onClick: openEditDialog,
          disabled: Boolean(directEditDisabledReason),
          tooltip: directEditDisabledReason,
        },
        ...(hasSeparateUpdate ? [{
          label: importingId !== null ? t('library.importing') : t(PUBLIC_CROP_IMPORT_LABELS.update),
          icon: <SyncOutlinedIcon fontSize="small" />,
          onClick: () => void importSelectedEntry(),
          disabled: importingId !== null || isSelectedSpeciesPending,
          tooltip: isSelectedSpeciesPending ? t('library.badges.speciesPendingTooltip') : undefined,
        }] : []),
        ...(primaryImport ? [{
          label: importingId !== null && !hasSeparateUpdate ? t('library.importing') : t(PUBLIC_CROP_IMPORT_LABELS[primaryImport]),
          icon: primaryImport === 'update' ? <SyncOutlinedIcon fontSize="small" /> : <DownloadOutlinedIcon fontSize="small" />,
          onClick: () => void handleImport(),
          disabled: importingId !== null || isSelectedSpeciesPending,
          tooltip: isSelectedSpeciesPending ? t('library.badges.speciesPendingTooltip') : undefined,
          variant: 'contained' as const,
        }] : []),
      ]}
    />
  ) : null), [
    directEditDisabledReason,
    handleImport,
    hasOverflowMenuActions,
    hasSeparateUpdate,
    importingId,
    importSelectedEntry,
    isSelectedSpeciesPending,
    openEditDialog,
    primaryImport,
    selectedCrop,
    t,
    useCompactLibraryLayout,
    varietyImport,
  ]);
  return (
    <PageContainer variant="xwide">
      <Box sx={{ width: '100%' }}>
        <Stack spacing={1.5}>
          <GuestDemoNotice messageKey="cropLibraryNotice" />
          {isContributionsView && user && !isGuestDemo ? (
            <MyContributionsView
              initialScope={contributionsScopeFromUrl}
              initialContributionId={contributionIdFromUrl}
              initialPublicCropId={contributionsPublicCropIdFromUrl}
              onBack={returnToLibrary}
              onScopeChange={(nextScope) => navigateToContributionsState({ scope: nextScope, contributionId: null, replace: true })}
              onContributionSelect={(nextId) => navigateToContributionsState({ contributionId: nextId, replace: true })}
              onClearPublicCropFilter={() => navigateToContributionsState({ publicCropId: null, replace: true })}
            />
          ) : (
          <>
          {loadError ? <Alert severity="error" sx={loadRetryAlertSx} action={<LoadRetryButton disabled={isCropLoading} onClick={() => { void loadCrops({ preserveExisting: crops.length > 0 }); }} />}>{loadError}</Alert> : null}
          {unavailableEntry ? (
            <Alert
              severity="info"
              sx={loadRetryAlertSx}
              onClose={() => setUnavailableEntry(null)}
            >
              <Stack spacing={1}>
                <Box sx={{ overflowWrap: 'anywhere' }}>
                  {unavailableEntry.identity ? (
                    <Typography variant="subtitle2" data-testid="unavailable-entry-name">
                      {getPublicCropTitle(unavailableEntry.identity, language, t('library.translation.missingName'))}
                    </Typography>
                  ) : null}
                  <Typography variant="body2">
                    {unavailableEntry.replacedBy
                      ? formatSpeciesChangePointer(unavailableEntry.replacedBy, t)
                      : unavailableEntry.entryStatus === 'withdrawn'
                        ? t('library.page.entryUnavailable.withdrawn')
                        : unavailableEntry.entryStatus === 'removed'
                          ? t('library.page.entryUnavailable.removed')
                          : t('library.page.entryUnavailable.generic')}
                  </Typography>
                  {unavailableEntry.removalReason ? (
                    <Typography variant="body2">
                      {t('library.page.entryUnavailable.reason', {
                        reason: t(`library.removeReasons.${unavailableEntry.removalReason}`),
                      })}
                    </Typography>
                  ) : null}
                </Box>
                {unavailableEntry.sourceCropId !== null || unavailableEntry.canRestore || successorEntries.length > 0 ? (
                  <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    {successorEntries.map((successor) => (
                      <Button
                        key={successor.crop_species_id}
                        size="small"
                        variant="outlined"
                        data-testid="public-crop-successor-link"
                        onClick={() => updateSelectedCropId(successor.public_crop_id, { replace: false })}
                      >
                        {t('library.page.entryUnavailable.openSuccessor', { name: successor.display_name })}
                      </Button>
                    ))}
                    {unavailableEntry.sourceCropId !== null ? (
                      <Button
                        component={RouterLink}
                        to={`/app/crops?cropId=${unavailableEntry.sourceCropId}`}
                        size="small"
                        variant="outlined"
                      >
                        {t('library.page.entryUnavailable.openCropToRepublish')}
                      </Button>
                    ) : null}
                    {unavailableEntry.canRestore ? (
                      <Button
                        size="small"
                        variant="contained"
                        startIcon={<RestoreOutlinedIcon fontSize="small" />}
                        disabled={restoringUnavailableEntry}
                        onClick={() => void handleRestoreUnavailableEntry()}
                      >
                        {restoringUnavailableEntry
                          ? t('library.moderation.saving')
                          : t('library.moderation.removed.restore')}
                      </Button>
                    ) : null}
                    {unavailableEntry.entryStatus === 'removed' && canModeratePublicLibrary ? (
                      <Button
                        component={RouterLink}
                        to={moderationTabPath('published')}
                        size="small"
                        variant="outlined"
                      >
                        {t('library.moderation.title')}
                      </Button>
                    ) : null}
                  </Stack>
                ) : null}
              </Stack>
            </Alert>
          ) : null}

          {(!loadError || crops.length > 0) ? <Box
            ref={libraryAreaRef}
            sx={{
              display: 'flex',
              flexDirection: { xs: 'column', md: 'row' },
              gap: { xs: 1.25, lg: 1.1, xl: 1.25 },
              height: { md: libraryAreaMaxHeight !== null ? `${libraryAreaMaxHeight}px` : 'calc(100vh - 210px)' },
            }}
          >
            {!useCompactLibraryLayout ? (
            <Card
              variant="outlined"
              sx={{
                ...libraryCardSx,
                width: { md: 256, lg: 300, xl: 330 },
                flexShrink: 0,
                height: { md: '100%' },
                // Flex items default to `min-height: auto`, which ignores the
                // parent's bounded height and lets content push the card taller
                // than its 100% instead of letting the inner list scroll.
                minHeight: { xs: 280, md: 0 },
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <Box component="form" onSubmit={handleSearchSubmit} sx={{ p: 1.5, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'action.hover' }}>
                <CropSearchToolbar
                  search={{
                    inputRef: searchInputRef,
                    value: query,
                    onChange: (event) => setQuery(event.target.value),
                    onFocus: () => setIsSearchInputFocused(true),
                    onBlur: () => setIsSearchInputFocused(false),
                    placeholder: t('library.searchLabel'),
                    size: 'small',
                    endAdornment: query ? (
                      <AppTooltip title={t('clearSearch')}>
                        <IconButton
                          size="small"
                          aria-label={t('clearSearch')}
                          onClick={() => {
                            setQuery('');
                            searchInputRef.current?.focus();
                          }}
                        >
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      </AppTooltip>
                    ) : null,
                  }}
                  actions={<>
                    {libraryFilterButton}
                    <PublicCropBatchSelectButton batch={batch} disabled={importingId !== null} />
                  </>}
                />
              </Box>
              <PublicCropBatchActions batch={batch} loading={isCropLoading || loadStatus === 'error'} />
              {isCropLoading ? (
                <Box sx={{ minHeight: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Stack spacing={1} sx={{ alignItems: "center", }} >
                    <CircularProgress size={28} />
                    <Typography variant="body2" color="text.secondary">{t('messages.loadingCrops')}</Typography>
                  </Stack>
                </Box>
              ) : loadStatus === 'error' ? (
                <Box sx={{ p: 2 }}>
                  <Alert severity="error">{loadError}</Alert>
                </Box>
              ) : filteredLibraryCrops.length === 0 ? (
                <Box sx={{ p: 3, textAlign: 'center' }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                    {t('library.emptyState.noResultsTitle')}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
                    {t('library.empty')}
                  </Typography>
                </Box>
              ) : (
                <PublicCropHierarchyList
                  listRef={cropListRef}
                  crops={filteredLibraryCrops}
                  batchSelection={batch.selection}
                  selectedCropId={selectedCropId}
                  isSpeciesView={isSpeciesView}
                  storageKey="publicCropLibrary"
                  searchQuery={query}
                  autoFocusSelected={!useCompactLibraryLayout && !isSearchInputFocused && libraryFilterAnchorEl === null}
                  dense
                  ariaLabel={t('library.page.title')}
                  onScroll={handleCropListScroll}
                  onSelect={(crop, { kind, speciesKey }) => {
                    updateSelectedCropId(crop.id, {
                      replace: false,
                      speciesViewKey: kind === 'species' ? speciesKey : null,
                    });
                  }}
                  // MUI breakpoint values cascade upward when not overridden, so the
                  // mobile-only 280px cap must be explicitly cleared at md+ or it
                  // silently caps the list there too, leaving the flex-grown space
                  // below it blank no matter how tall the surrounding card is.
                  sx={{
                    py: { xs: 0.5, lg: 0.75 },
                    px: { xs: 0.5, lg: 0.75 },
                    maxHeight: { xs: 280, md: 'none' },
                    flex: { md: 1 },
                    minHeight: 0,
                    overflow: 'auto',
                  }}
                />
              )}
            </Card>
            ) : null}

            <Box
              sx={{
                minWidth: 0,
                width: '100%',
                flex: { md: 1 },
                display: 'flex',
                justifyContent: 'flex-start',
                height: { md: '100%' },
              }}
            >
              <Card
                ref={detailPaneRef}
                variant="outlined"
                sx={{
                  ...libraryCardSx,
                  width: '100%',
                  maxWidth: { sm: 920, lg: 980, xl: 1040 },
                  minHeight: 420,
                  // The card itself (not a wider wrapper spanning the full column) owns
                  // the bounded height and scroll, so its own scrollbar hugs the card's
                  // right edge instead of sitting far away at the wrapper's full width.
                  height: { md: '100%' },
                  overflowY: { md: 'auto' },
                }}
              >
                {isCropLoading && !selectedCrop ? (
                  <Box sx={{ minHeight: 420, display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3 }}>
                    <Stack spacing={1} sx={{ alignItems: "center", }} >
                      <CircularProgress size={28} />
                      <Typography variant="body2" color="text.secondary">{t('messages.loadingCrops')}</Typography>
                    </Stack>
                  </Box>
                ) : loadStatus === 'error' && !selectedCrop ? (
                  <Box sx={{ p: { xs: 2, sm: 2.5 } }}>
                    <Alert severity="error">{loadError}</Alert>
                  </Box>
                ) : !selectedCrop ? (
                <Box sx={{ p: { xs: 3, sm: 4 }, display: 'flex', flexDirection: 'column', gap: { xs: 3, sm: 3.5 } }}>
                  <Stack spacing={1} sx={{ textAlign: 'center', maxWidth: 480, mx: 'auto',
                    alignItems: "center", }}  >
                    <Box
                      sx={{
                        width: 56,
                        height: 56,
                        borderRadius: '50%',
                        bgcolor: 'success.50',
                        color: 'success.main',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <SpaOutlinedIcon sx={{ fontSize: 30 }} />
                    </Box>
                    <Typography variant="h6" sx={{ fontWeight: 700, textWrap: 'balance' }}>
                      {t('library.emptyState.noSelectionTitle')}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {t('library.emptyState.noSelectionDescription')}
                    </Typography>
                    {useCompactLibraryLayout && crops.length > 0 ? (
                      <Button variant="outlined" onClick={() => setMobileSelectorOpen(true)}>
                        {t('selectCrop')}
                      </Button>
                    ) : null}
                  </Stack>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: { xs: 2.5, sm: 3 } }}>
                    <Stack spacing={0.75} sx={{ textAlign: 'center',
                      alignItems: "center", }}  >
                      <SearchOutlinedIcon sx={{ color: 'success.main', fontSize: 28 }} />
                      <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                        {t('library.emptyState.discoverTitle')}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                        {t('library.emptyState.discoverDescription')}
                      </Typography>
                    </Stack>
                    <Stack spacing={0.75} sx={{ textAlign: 'center',
                      alignItems: "center", }}  >
                      <DownloadOutlinedIcon sx={{ color: 'success.main', fontSize: 28 }} />
                      <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                        {t('library.emptyState.importTitle')}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                        {t('library.emptyState.importDescription')}
                      </Typography>
                    </Stack>
                    <Stack spacing={0.75} sx={{ textAlign: 'center',
                      alignItems: "center", }}  >
                      <HistoryOutlinedIcon sx={{ color: 'success.main', fontSize: 28 }} />
                      <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                        {t('library.emptyState.improveTitle')}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                        {t(directEditDisabledReason
                          ? 'library.emptyState.improveDescription'
                          : 'library.emptyState.improveDescriptionModerator')}
                      </Typography>
                    </Stack>
                  </Box>
                </Box>
                ) : (
                <Stack sx={{ minHeight: '100%' }}>
                  <CardContent sx={{ p: { xs: 2, sm: 2.5 }, '&:last-child': { pb: { xs: 2, sm: 2.5 } } }}>
                    <Stack
                      data-testid="public-crop-detail-header"
                      direction="row"
                      spacing={1.5}
                      useFlexGap
                      // The actions stay beside the title and move below it only
                      // when a word of the crop name would not fit next to them
                      // (see detailHeaderStyles.ts). Phones keep one non-wrapping row.
                      sx={[
                        { flexWrap: "nowrap", alignItems: "flex-start", justifyContent: "space-between" },
                        !useCompactLibraryLayout && detailHeaderRowSx,
                      ]}
                    >
                      <Box
                        sx={[
                          { minWidth: 0, flex: 1, display: 'flex', alignItems: 'stretch', gap: 1.75 },
                          !useCompactLibraryLayout && detailHeaderTitleColumnSx,
                        ]}
                      >
                        <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', py: 0.25 }}>
                          {useCompactLibraryLayout ? (
                            <CropTitleSelectorButton
                              title={selectedCropName.text}
                              ariaLabel={t('selectCrop')}
                              onClick={() => setMobileSelectorOpen(true)}
                              titleSx={{ fontSize: '1.5rem' }}
                            />
                          ) : (
                            <Typography variant="h5" component="h2" sx={[{ fontWeight: 600, lineHeight: 1.2 }, detailHeaderTitleTextSx]}>
                              {selectedCropName.text}
                            </Typography>
                          )}
                          {selectedCrop.variety ? (
                            !isSpeciesView ? (
                              <Stack spacing={0.25} sx={{ mt: 0.5 }}>
                                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700, textTransform: 'uppercase' }}>
                                  {t('hierarchy.varietyLabel')}
                                </Typography>
                                <Typography variant="body2" color="text.primary" sx={{ fontWeight: 600 }}>
                                  {selectedCrop.variety}
                                </Typography>
                              </Stack>
                            ) : null
                          ) : null}
                          <Stack direction="row" spacing={0.75} sx={{ mt: 1,
                            flexWrap: "wrap", }}  useFlexGap >
                            {isSelectedSpeciesPending ? <CropSpeciesPendingChip /> : null}
                            {selectedCrop.project_import_status ? <PublicCropLinkStatus /> : null}
                            <Chip size="small" label={t('library.page.byAuthor', { author: selectedCrop.created_by_label || anonymousLabel })} variant="outlined" />
                          </Stack>
                        </Box>
                      </Box>
                      {cropActions ? (
                        <Box sx={{ flexShrink: 0, ml: 'auto' }}>
                          {cropActions}
                        </Box>
                      ) : null}
                    </Stack>
                  </CardContent>
                  <Divider />
                  <Tabs
                    value={activeTab}
                    onChange={handleTabChange}
                    variant={isMobile ? 'fullWidth' : 'scrollable'}
                    allowScrollButtonsMobile
                    sx={{ px: { xs: 1, sm: 2 } }}
                  >
                    <Tab icon={isMobile ? undefined : <SpaOutlinedIcon />} iconPosition="start" label={<span>{t('library.page.tabs.details')}</span>} />
                    <Tab icon={isMobile ? undefined : <HistoryOutlinedIcon />} iconPosition="start" label={<span>{t('library.page.tabs.versions')}</span>} />
                    <Tab
                      icon={isMobile ? undefined : <ForumOutlinedIcon />}
                      iconPosition="start"
                      label={<span>{t('library.page.tabs.discussion')}</span>}
                      onClick={() => {
                        if (selectedTopicId !== null) {
                          closeSelectedTopic();
                        }
                      }}
                    />
                  </Tabs>
                  <Divider />

                    {activeTab === 0 ? (
                      <Stack spacing={2.5} sx={{ p: { xs: 2, sm: 2.5 } }}>
                        {showVarietyValueLegend ? (
                          <VarietyValueLegend
                            sampleLabel={t('hierarchy.ownValueLegendSample')}
                            description={t('hierarchy.ownValueLegendDescription')}
                          />
                        ) : null}

                        {/* Same order and headings as the crop details on the crops page
                            (docs/crop-detail.md); a section without any value is left out,
                            and so is every field without one. */}
                        {[
                          isSpeciesView && editFormCrop ? (
                            <CropVarietiesOverview
                              key="varieties"
                              publicLibrary
                              varieties={publicVarietyRows}
                              summary={varietyCounts ? <PublicCropVarietySummary counts={varietyCounts} /> : undefined}
                              cropCrop={editFormCrop}
                              onSelect={(crop) => {
                                if (crop.id !== undefined) {
                                  updateSelectedCropId(crop.id, { replace: false });
                                }
                              }}
                            />
                          ) : null,
                          <DetailSection key="general" title={t('library.page.sections.general')} outlined>
                            <DetailGrid>
                              <DetailRow label={t('library.page.fields.cropSpecies')} value={selectedCropName.text || t('library.page.notSpecified')} />
                              {!isSpeciesView && hasDetailValue(selectedCrop.variety) ? (
                                <DetailRow label={t('library.page.fields.variety')} value={selectedCrop.variety ?? ''} />
                              ) : null}
                              {!isSpeciesView && selectedCrop.variety && hasDetailValue(selectedCrop.seed_type) ? (
                                <DetailRow
                                  label={t('form.seedType')}
                                  value={getSeedTypeLabel(selectedCrop.seed_type, t)}
                                  valueEndAdornment={renderFieldProvenance('seed_type', t('form.seedType'))}
                                />
                              ) : null}
                              {hasDetailValue(publicBotanicalName.value) ? (
                                <DetailRow
                                  label={t('form.botanicalName')}
                                  value={publicBotanicalName.value}
                                  source={publicBotanicalName.derived ? undefined : getPublicFieldSource('botanical_name')}
                                  caption={publicBotanicalName.derived ? t('form.botanicalNameFromSpecies') : null}
                                  valueEndAdornment={publicBotanicalName.derived
                                    ? null
                                    : renderFieldProvenance('botanical_name', t('form.botanicalName'))}
                                />
                              ) : null}
                              {hasDetailValue(getPublicFieldValue('eppo_code', selectedCrop.eppo_code)) ? (
                                <DetailRow
                                  label={t('library.eppoCode')}
                                  value={<EppoCodeLink code={getPublicFieldValue('eppo_code', selectedCrop.eppo_code)} />}
                                />
                              ) : null}
                              {selectedCrop.crop_species_group ? (
                                <DetailRow
                                  label={t('library.speciesGroup.detailLabel')}
                                  value={selectedCrop.crop_species_group.id === selectedCrop.crop_species
                                    ? t('library.speciesGroup.isGroupSummary', {
                                      count: selectedCrop.crop_species_group.member_count,
                                    })
                                    : t('library.speciesGroup.belongsToSummary', {
                                      group: selectedCrop.crop_species_group.display_name || selectedCrop.crop_species_group.name,
                                      count: selectedCrop.crop_species_group.member_count,
                                    })}
                                />
                              ) : null}
                              {publicLifeCycleRows.map(({ field, value }) => (
                                <DetailRow
                                  key={field}
                                  label={t(`siteHealth.fields.${field}`)}
                                  value={formatSiteHealthValue(field, value, t)}
                                  source={getPublicFieldSource(field)}
                                  valueEndAdornment={field === 'life_cycle'
                                    ? renderFieldProvenance('life_cycle', t(`siteHealth.fields.${field}`))
                                    : null}
                                />
                              ))}
                            </DetailGrid>
                          </DetailSection>,
                          hasSpecificPropertyValues(selectedCrop.specific_property_profile, selectedCrop.specific_properties) ? (
                            <SpecificPropertiesDetails
                              key="specific-properties"
                              profile={selectedCrop.specific_property_profile}
                              values={selectedCrop.specific_properties}
                              variety={selectedCrop.variety}
                              titleEndAdornment={renderFieldProvenance('specific_properties', t('specificProperties.title'))}
                              t={t}
                            />
                          ) : null,
                          hasAnyDetailValue(
                            getPublicFieldValue('crop_family', selectedCrop.crop_family),
                            getPublicFieldValue('nutrient_demand', selectedCrop.nutrient_demand),
                          ) ? (
                            <DetailSection key="rotation" title={t('form.sectionCropRotation')}>
                              <DetailGrid>
                                {hasDetailValue(getPublicFieldValue('crop_family', selectedCrop.crop_family)) ? (
                                  <DetailRow
                                    label={t('library.page.fields.cropFamily')}
                                    value={plantFamilies.getName(getPublicFieldValue('crop_family', selectedCrop.crop_family))}
                                    source={getPublicFieldSource('crop_family')}
                                    valueEndAdornment={renderFieldProvenance('crop_family', t('library.page.fields.cropFamily'))}
                                  />
                                ) : null}
                                {hasDetailValue(getPublicFieldValue('nutrient_demand', selectedCrop.nutrient_demand)) ? (
                                  <DetailRow
                                    label={t('library.page.fields.nutrientDemand')}
                                    value={getNutrientDemandLabel(getPublicFieldValue('nutrient_demand', selectedCrop.nutrient_demand), t, t('library.page.notSpecified'))}
                                    source={getPublicFieldSource('nutrient_demand')}
                                    valueEndAdornment={renderFieldProvenance('nutrient_demand', t('library.page.fields.nutrientDemand'))}
                                  />
                                ) : null}
                              </DetailGrid>
                            </DetailSection>
                          ) : null,
                          hasAnyDetailValue(
                            publicActiveCultivationTypes,
                            ...publicGrowthDurations.map(({ days }) => days),
                            getPublicFieldValue('harvest_duration_days', selectedCrop.harvest_duration_days),
                            getPublicFieldValue('propagation_duration_days', selectedCrop.propagation_duration_days),
                            getPublicFieldValue('annual_harvest_window', selectedCrop.annual_harvest_window),
                            getPublicFieldValue('first_harvest_delay_years', selectedCrop.first_harvest_delay_years),
                          ) ? (
                            <DetailSection key="timing" title={t('form.sectionTiming')}>
                              <CropTimingDetails
                                cultivationTypes={publicActiveCultivationTypes}
                                cultivationSource={getPublicFieldSource('cultivation_types') ?? getPublicFieldSource('cultivation_type')}
                                cultivationEndAdornment={renderFieldProvenance('cultivation_types', t('form.cultivationType'))}
                                isPerennial={publicPlanningType === 'perennial'}
                                annualWindow={getPublicFieldValue('annual_harvest_window', selectedCrop.annual_harvest_window)}
                                delay={getPublicFieldValue('first_harvest_delay_years', selectedCrop.first_harvest_delay_years)}
                                value={field => getPublicFieldValue(field, selectedCrop[field])}
                                growthDurations={publicGrowthDurations}
                                source={getPublicFieldSource}
                                valueEndAdornment={(field, label) => (field === 'propagation_duration_days' && publicActiveCultivationTypes.length > 0
                                  ? null
                                  : renderFieldProvenance(field, label))}
                                locale={locale}
                                t={t}
                              />
                            </DetailSection>
                          ) : null,
                          showSowingDepth || hasAnyDetailValue(
                            getPublicFieldValue('distance_within_row_m', selectedCrop.distance_within_row_m),
                            getPublicFieldValue('row_spacing_m', selectedCrop.row_spacing_m),
                          ) ? (
                            <DetailSection key="spacing" title={t('form.sectionPlanting')}>
                              <DetailGrid>
                                {hasDetailValue(getPublicFieldValue('distance_within_row_m', selectedCrop.distance_within_row_m)) ? (
                                  <DetailRow
                                    label={t('library.page.fields.distanceWithinRow')}
                                    value={formatSpacingInMeters(getPublicFieldValue('distance_within_row_m', selectedCrop.distance_within_row_m), t('library.page.notSpecified'), measurements)}
                                    source={getPublicFieldSource('distance_within_row_m')}
                                    valueEndAdornment={renderFieldProvenance('distance_within_row_m', t('library.page.fields.distanceWithinRow'))}
                                  />
                                ) : null}
                                {hasDetailValue(getPublicFieldValue('row_spacing_m', selectedCrop.row_spacing_m)) ? (
                                  <DetailRow
                                    label={t('library.page.fields.rowSpacing')}
                                    value={formatSpacingInMeters(getPublicFieldValue('row_spacing_m', selectedCrop.row_spacing_m), t('library.page.notSpecified'), measurements)}
                                    source={getPublicFieldSource('row_spacing_m')}
                                    valueEndAdornment={renderFieldProvenance('row_spacing_m', t('library.page.fields.rowSpacing'))}
                                  />
                                ) : null}
                                {showSowingDepth ? (
                                  <DetailRow
                                    label={t('library.page.fields.sowingDepth')}
                                    value={formatDepthRangeInMeters(sowingDepth, sowingDepthMax, t, measurements)}
                                    source={getPublicFieldSource('sowing_depth_m') ?? getPublicFieldSource('sowing_depth_max_m')}
                                    valueEndAdornment={renderFieldProvenance('sowing_depth_m', t('library.page.fields.sowingDepth'))}
                                  />
                                ) : null}
                              </DetailGrid>
                            </DetailSection>
                          ) : null,
                          hasAnyDetailValue(
                            harvestMethod,
                            expectedYield,
                            getPublicFieldValue('average_harvest_piece_weight_g', selectedCrop.average_harvest_piece_weight_g),
                            getPublicFieldValue('average_harvest_bunch_weight_g', selectedCrop.average_harvest_bunch_weight_g),
                          ) ? (
                            <DetailSection key="yield" title={t('form.sectionYield')}>
                              <DetailGrid>
                                {hasDetailValue(harvestMethod) ? (
                                  <DetailRow
                                    label={t('library.page.fields.harvestMethod')}
                                    value={getHarvestMethodLabel(harvestMethod, t, t('library.page.notSpecified'), measurements)}
                                    source={getPublicFieldSource('harvest_method')}
                                    valueEndAdornment={expectedYield == null || !hasDetailValue(expectedYield)
                                      ? renderFieldProvenance('expected_yield', t('library.page.fields.harvestMethod'))
                                      : null}
                                  />
                                ) : null}
                                {expectedYield != null && hasDetailValue(expectedYield) ? (
                                  <DetailRow
                                    label={t('library.page.fields.expectedYield')}
                                    value={`${formatExpectedYield(expectedYield, harvestMethod, t('library.page.notSpecified'), measurements)} ${expectedYieldUnit}`}
                                    source={getPublicFieldSource('expected_yield')}
                                    valueEndAdornment={renderFieldProvenance('expected_yield', t('library.page.fields.expectedYield'))}
                                  />
                                ) : null}
                                {([
                                  ['average_harvest_piece_weight_g', 'form.averageHarvestPieceWeight'],
                                  ['average_harvest_bunch_weight_g', 'form.averageHarvestBunchWeight'],
                                ] as const).map(([field, label]) => {
                                  const value = getPublicFieldValue(field, selectedCrop[field]);
                                  return hasDetailValue(value) ? (
                                    <DetailRow
                                      key={field}
                                      label={t(label, { unit: measurements.unit('smallWeight') })}
                                      value={measurements.number(Number(value), 'smallWeight', { maximumFractionDigits: 3 })}
                                      source={getPublicFieldSource(field)}
                                      valueEndAdornment={renderFieldProvenance(field, t(label, { unit: measurements.unit('smallWeight') }))}
                                    />
                                  ) : null;
                                })}
                              </DetailGrid>
                            </DetailSection>
                          ) : null,
                          hasAnyDetailValue(
                            publicSeedRateRows,
                            getPublicFieldValue('seeding_requirement', selectedCrop.seeding_requirement),
                            getPublicFieldValue('thousand_kernel_weight_g', selectedCrop.thousand_kernel_weight_g),
                          ) ? (
                            <DetailSection key="seed" title={t('form.seedRateSectionTitle')}>
                              <CropSeedDetails
                                activeCultivationTypes={publicActiveCultivationTypes}
                                seedRateRows={publicSeedRateRows}
                                showSeedSafetyMargin={false}
                                seedingRequirement={getPublicFieldValue('seeding_requirement', selectedCrop.seeding_requirement)}
                                seedingRequirementSource={getPublicFieldSource('seeding_requirement')}
                                seedingRequirementType={getPublicFieldValue('seeding_requirement_type', selectedCrop.seeding_requirement_type)}
                                seedingRequirementTypeSource={getPublicFieldSource('seeding_requirement_type')}
                                thousandKernelWeightG={getPublicFieldValue('thousand_kernel_weight_g', selectedCrop.thousand_kernel_weight_g)}
                                thousandKernelWeightSource={getPublicFieldSource('thousand_kernel_weight_g')}
                                seedRateEndAdornment={renderFieldProvenance(
                                  'seed_rate_value',
                                  publicActiveCultivationTypes.length > 1
                                    ? t('detail.fields.seedRateByCultivation')
                                    : t('form.seedAmountLabel'),
                                )}
                                seedingRequirementEndAdornment={renderFieldProvenance('seeding_requirement', t('detail.fields.seedingRequirement'))}
                                thousandKernelWeightEndAdornment={renderFieldProvenance('thousand_kernel_weight_g', t('form.thousandKernelWeightLabel'))}
                                locale={locale}
                                t={t}
                              />
                            </DetailSection>
                          ) : null,
                          germinationRows.length > 0 ? (
                            <CropGerminationDetails
                              key="germination"
                              rows={germinationRows}
                              source={getPublicFieldSource}
                              valueEndAdornment={(field, label) => renderFieldProvenance(field, label)}
                              t={t}
                              locale={locale}
                            />
                          ) : null,
                          (publicPlantHealth?.entries.length || hasAnyDetailValue(...SITE_HEALTH_FIELDS.map((field) => getPublicFieldValue(field, selectedCrop[field])))) ? (
                            <DetailSection key="siteHealth" title={t('siteHealth.title')}>
                              <DetailGrid>
                                {SITE_HEALTH_FIELDS.filter(field => (
                                  field !== 'pests_diseases'
                                  && hasDetailValue(getPublicFieldValue(field, selectedCrop[field]))
                                ))
                                  .map(field => (
                                    <DetailRow
                                      key={field}
                                      label={t(`siteHealth.fields.${field}`)}
                                      value={formatSiteHealthValue(field, getPublicFieldValue(field, selectedCrop[field]), t)}
                                      source={getPublicFieldSource(field)}
                                      valueEndAdornment={renderFieldProvenance(field, t(`siteHealth.fields.${field}`))}
                                    />
                                  ))}
                                {publicPlantHealth?.entries.length ? (
                                  <Box sx={{ gridColumn: '1 / -1' }}>
                                    <PlantHealthChips
                                      value={publicPlantHealth}
                                      labelEndAdornment={renderFieldProvenance('plant_health', t('plantHealth.label'))}
                                    />
                                  </Box>
                                ) : null}
                                {hasDetailValue(getPublicFieldValue('pests_diseases', selectedCrop.pests_diseases)) ? (
                                  <Box sx={{ gridColumn: '1 / -1' }}>
                                    <DetailRow
                                      label={t('plantHealth.notes')}
                                      value={formatSiteHealthValue('pests_diseases', getPublicFieldValue('pests_diseases', selectedCrop.pests_diseases), t)}
                                      source={getPublicFieldSource('pests_diseases')}
                                      labelEndAdornment={renderFieldProvenance('pests_diseases', t('plantHealth.notes'))}
                                    />
                                  </Box>
                                ) : null}
                              </DetailGrid>
                            </DetailSection>
                          ) : null,
                          selectedCompanionRows.length > 0 ? (
                            <LibraryCompanionsSection
                              key="companions"
                              rows={selectedCompanionRows}
                              titleEndAdornment={renderFieldProvenance('companions', t('companions.title'))}
                              onSelectEntry={(entry) => updateSelectedCropId(entry.id)}
                            />
                          ) : null,
                          hasDetailValue(selectedCropDescription.text) ? (
                            <DetailSection
                              key="notes"
                              title={t('library.page.sections.notes')}
                              titleEndAdornment={renderFieldProvenance('notes', t('library.page.sections.notes'))}
                              outlined
                              showHeaderDivider
                            >
                              {/* The public description is translatable; when only
                                  another language exists, say so instead of showing
                                  it as if it were this language. */}
                              <LocalizedMarkdownNotes
                                localized={selectedCropDescription}
                                fallbackAction={canEditPublicCrop ? (
                                  <Button
                                    size="small"
                                    variant="outlined"
                                    startIcon={<TranslateOutlinedIcon fontSize="small" />}
                                    onClick={openTranslationDialog}
                                  >
                                    {t('library.translation.addTranslationAction', {
                                      language: getLanguageDisplayName(currentLanguageCode, language),
                                    })}
                                  </Button>
                                ) : null}
                              />
                            </DetailSection>
                          ) : null,
                          hasAnyDetailValue(selectedCrop.original_language_code, selectedCrop.published_at, selectedCrop.updated_at) ? (
                          <DetailSection key="metadata" title={t('library.page.sections.metadata')}>
                            <DetailGrid>
                              {hasDetailValue(selectedCrop.original_language_code) ? (
                                <DetailRow label={t('library.page.fields.originalLanguage')} value={getLanguageLabel(selectedCrop.original_language_code, i18n.resolvedLanguage ?? i18n.language, t('library.page.notSpecified'))} />
                              ) : null}
                              {hasDetailValue(selectedCrop.published_at) ? (
                                <DetailRow label={t('library.page.fields.publishedAt')} value={formatDate(selectedCrop.published_at)} />
                              ) : null}
                              {hasDetailValue(selectedCrop.updated_at) ? (
                                <DetailRow label={t('library.page.fields.updatedAt')} value={formatDate(selectedCrop.updated_at)} />
                              ) : null}
                            </DetailGrid>
                          </DetailSection>
                          ) : null,
                        ]
                          .filter((section) => section !== null)
                          .map((section, index) => (
                            <Fragment key={section.key}>
                              {index > 0 ? <Divider /> : null}
                              {section}
                            </Fragment>
                          ))}
                    </Stack>
                  ) : null}

                  {activeTab === 1 ? (
                    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 } }}>
                      {collaborationStatus === 'loading' ? <CircularProgress size={24} /> : null}
                      {collaborationStatus === 'error' ? <Alert severity="error">{t('library.page.collaborationLoadError')}</Alert> : null}
                      {versions.length === 0 ? (
                        <Typography variant="body2" color="text.secondary">
                          {t('library.page.versions.empty')}
                        </Typography>
                      ) : (
                        <Stack spacing={1.25}>
                          {versions.map((revision, index) => (
                            <VersionCard
                              key={revision.id}
                              revision={revision}
                              currentVersion={selectedCrop.version}
                              anonymousLabel={anonymousLabel}
                              formatDate={formatDate}
                              onRevert={handleRevertVersion}
                              revertingVersion={revertingVersion}
                              t={t}
                              measurements={measurements}
                              valuesAfter={versionValues[index]}
                              valuesBefore={versionValues[index + 1]}
                              onDiscuss={startDiscussionForVersion}
                              writeDisabledReason={guestDemoEditReason}
                            />
                          ))}
                        </Stack>
                      )}
                    </Stack>
                  ) : null}

                  {activeTab === 2 ? (
                    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 } }}>
                      {/* Reading an existing discussion stays possible; only
                          writing waits for the species review. */}
                      {isSelectedSpeciesPending ? (
                        <Alert severity="info">{t('library.badges.speciesPendingTooltip')}</Alert>
                      ) : null}
                      <GuestDemoNotice messageKey="cropLibraryDiscussion" />
                      {collaborationStatus === 'loading' ? <CircularProgress size={24} /> : null}
                      {collaborationStatus === 'error' ? <Alert severity="error">{t('library.page.collaborationLoadError')}</Alert> : null}
                      {selectedTopicId === null ? (
                        <Stack spacing={1.25}>
                          {!newTopicOpen && topics.length > 0 ? (
                            <Button
                              ref={newTopicButtonRef}
                              variant="outlined"
                              startIcon={<AddOutlinedIcon />}
                              sx={{ alignSelf: 'flex-start' }}
                              onClick={openNewTopicForm}
                              disabled={isDiscussionWritingDisabled}
                            >
                              {t('library.page.discussion.newTopic')}
                            </Button>
                          ) : null}
                          {newTopicOpen ? anonymousPostingNotice : null}
                          {newTopicOpen ? (
                            <Box component="form" noValidate onSubmit={(event) => void handleCommentSubmit(event)} sx={{ display: 'grid', gap: 1, pb: 1.25, borderBottom: '1px solid', borderColor: 'divider' }}>
                              <Typography variant="subtitle2">{t('library.page.discussion.newTopic')}</Typography>
                              <Box ref={newTopicTitleContainerRef}>
                                <TextField
                                  inputRef={newTopicTitleInputRef}
                                  label={t('library.page.discussion.titleLabel')}
                                  value={topicTitle}
                                  onChange={(event) => {
                                    const nextValue = event.target.value;
                                    setTopicTitle(nextValue);
                                    if (newTopicErrors.title && nextValue.trim()) {
                                      setNewTopicErrors((prev) => ({ ...prev, title: false }));
                                    }
                                  }}
                                  error={newTopicErrors.title}
                                  helperText={newTopicErrors.title ? t('library.page.discussion.titleRequired') : undefined}
                                  required
                                  fullWidth
                                />
                              </Box>
                              <Box ref={newTopicBodyContainerRef}>
                                <TextField
                                  inputRef={newTopicBodyInputRef}
                                  label={t('library.page.discussion.commentLabel')}
                                  value={commentBody}
                                  onChange={(event) => {
                                    const nextValue = event.target.value;
                                    setCommentBody(nextValue);
                                    if (newTopicErrors.body && nextValue.trim()) {
                                      setNewTopicErrors((prev) => ({ ...prev, body: false }));
                                    }
                                  }}
                                  error={newTopicErrors.body}
                                  helperText={newTopicErrors.body ? t('library.page.discussion.commentRequired') : undefined}
                                  required
                                  fullWidth
                                  multiline
                                  minRows={2}
                                  maxRows={8}
                                />
                              </Box>
                              {topicRevision ? (
                                <Stack direction="row" spacing={1} sx={{ alignItems: "center", }} >
                                  <Typography variant="caption" color="text.secondary">{t('library.page.discussion.versionReference')}</Typography>
                                  <Chip size="small" label={t('library.page.versions.versionTitle', { version: versions.find((version) => version.id === topicRevision)?.version })} />
                                </Stack>
                              ) : null}
                              <Stack direction="row" spacing={1}>
                                <Button type="submit" variant="contained" disabled={submittingComment || isDiscussionWritingDisabled}>{t('library.page.discussion.create')}</Button>
                                <Button type="button" onClick={cancelNewTopicForm} disabled={submittingComment}>{t('library.page.discussion.cancel')}</Button>
                              </Stack>
                            </Box>
                          ) : null}
                          {topics.length === 0 && !newTopicOpen ? (
                            <Box sx={{ display: 'grid', gap: 1 }}>
                              <Box>
                                <Typography variant="subtitle2">{t('library.page.discussion.emptyTitle')}</Typography>
                                <Typography variant="body2" color="text.secondary">{t('library.page.discussion.empty')}</Typography>
                              </Box>
                              <Button
                                ref={newTopicButtonRef}
                                variant="outlined"
                                startIcon={<AddOutlinedIcon />}
                                sx={{ justifySelf: 'flex-start' }}
                                onClick={openNewTopicForm}
                                disabled={isDiscussionWritingDisabled}
                              >
                                {t('library.page.discussion.newTopic')}
                              </Button>
                            </Box>
                          ) : topics.map((topic) => (
                            <ListItemButton
                              key={topic.id}
                              onClick={() => void openTopic(topic.id)}
                              sx={{
                                alignItems: 'flex-start',
                                borderBottom: '1px solid',
                                borderColor: 'divider',
                                borderRadius: 0,
                                cursor: 'pointer',
                                display: 'grid',
                                gap: 0.5,
                                gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) auto' },
                                px: 0,
                                py: 1.25,
                                '&:hover': { bgcolor: 'action.hover' },
                                '&.Mui-focusVisible': {
                                  boxShadow: (theme) => `inset 0 0 0 2px ${theme.palette.primary.main}`,
                                },
                              }}
                            >
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{topic.title}</Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {t('library.page.discussion.topicMeta', {
                                    author: getPublicAuthorLabel(topic, anonymousLabel, t),
                                    count: topic.comment_count,
                                    date: formatDate(topic.last_activity_at || topic.created_at),
                                  })}
                                </Typography>
                                {topic.last_comment_preview ? (
                                  <Typography
                                    variant="body2"
                                    color="text.secondary"
                                    sx={{
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                      mt: 0.25,
                                    }}
                                  >
                                    {formatDiscussionPreview(topic.last_comment_preview)}
                                  </Typography>
                                ) : null}
                              </Box>
                              {topic.version ? (
                                <Chip
                                  size="small"
                                  label={t('library.page.versions.versionTitle', { version: topic.version })}
                                  sx={{ justifySelf: { xs: 'flex-start', sm: 'flex-end' }, mt: { xs: 0.25, sm: 0 } }}
                                />
                              ) : null}
                            </ListItemButton>
                          ))}
                        </Stack>
                      ) : (
                        <Stack spacing={2}>
                          <Button
                            size="small"
                            variant="text"
                            startIcon={<ArrowBackOutlinedIcon />}
                            sx={{ alignSelf: 'flex-start' }}
                            onClick={closeSelectedTopic}
                          >
                            {t('library.page.discussion.back')}
                          </Button>
                          <Typography variant="h6" component="h2">
                            {selectedTopic?.title}
                          </Typography>
                          {commentsStatus === 'loading' || !selectedTopic ? <CircularProgress size={24} /> : null}
                          {commentsStatus === 'error' ? <Alert severity="error">{t('library.page.collaborationLoadError')}</Alert> : null}
                          {commentsStatus !== 'loading' && commentsStatus !== 'error' && selectedTopic ? (
                            <Stack spacing={2.25}>
                              {threadCommentTree.map((node) => (
                                <ThreadCommentBranch
                                  key={node.comment.id}
                                  node={node}
                                  depth={0}
                                  openingCommentId={threadCommentTree[0]?.comment.id}
                                  composeNotice={anonymousPostingNotice}
                                  anonymousLabel={anonymousLabel}
                                  formatDate={formatDate}
                                  replyTo={replyTo}
                                  editingCommentId={editingCommentId}
                                  commentActionMenu={commentActionMenu}
                                  submittingComment={submittingComment}
                                  writingDisabled={isDiscussionWritingDisabled}
                                  commentBody={commentBody}
                                  t={t}
                                  onReply={startReply}
                                  onEdit={startEdit}
                                  onDelete={(commentId) => void deleteComment(commentId)}
                                  onDeleteBlocked={showRootDeleteBlockedMessage}
                                  onOpenMenu={(commentId, anchorElement) => setCommentActionMenu({ commentId, anchorElement })}
                                  onCloseMenu={() => setCommentActionMenu(null)}
                                  onCancelEdit={cancelActiveCommentForm}
                                  onCommentSubmit={(event) => void handleCommentSubmit(event)}
                                  onCommentBodyChange={setCommentBody}
                                  registerReplyActionRef={registerReplyActionRef}
                                  registerCommentRef={registerCommentRef}
                                  activeFormInputRef={activeCommentFormInputRef}
                                />
                              ))}
                            </Stack>
                          ) : null}
                          {replyTo === null && editingCommentId === null && commentsStatus !== 'loading' && commentsStatus !== 'error' && selectedTopic ? (
                            anonymousPostingNotice
                          ) : null}
                          {replyTo === null && editingCommentId === null && commentsStatus !== 'loading' && commentsStatus !== 'error' && selectedTopic ? (
                            <CommentForm
                              body={commentBody}
                              disabled={submittingComment || isDiscussionWritingDisabled}
                              label={t('library.page.discussion.commentLabel')}
                              submitLabel={t('library.page.discussion.submit')}
                              t={t}
                              onBodyChange={setCommentBody}
                              onSubmit={(event) => void handleCommentSubmit(event)}
                            />
                          ) : null}
                        </Stack>
                      )}
                    </Stack>
                  ) : null}
                </Stack>
                )}
              </Card>
            </Box>
          </Box> : null}
          </>
          )}
        </Stack>
      </Box>
      {!isContributionsView && selectedCrop && hasOverflowMenuActions ? (
        <Menu
          anchorEl={rangeMenuAnchor}
          open={Boolean(rangeMenuAnchor)}
          onClose={() => setRangeMenuAnchor(null)}
        >
          {isDetailsTab ? (
            <MenuItem
              role="menuitemcheckbox"
              aria-checked={showEmptyRanges}
              selected={showEmptyRanges}
              onClick={() => {
                setShowEmptyRanges(value => !value);
                setRangeMenuAnchor(null);
              }}
            >
              <FactCheckOutlinedIcon sx={{ fontSize: 18, mr: 1, color: 'text.secondary' }} />
              {t('detail.ranges.showAll')}
            </MenuItem>
          ) : null}
          {isDetailsTab && canModeratePublicLibrary && selectedCrop.status === 'published' ? (
            <MenuItem
              onClick={() => {
                setRangeMenuAnchor(null);
                openProvenanceDialog();
              }}
            >
              <LockOutlinedIcon sx={{ fontSize: 18, mr: 1, color: 'text.secondary' }} />
              {t('library.provenance.manageAction')}
            </MenuItem>
          ) : null}
          {isDetailsTab && canWithdrawOwnEntry ? <Divider sx={{ my: 0.5 }} /> : null}
          {canWithdrawOwnEntry ? (
            <MenuItem
              onClick={() => {
                setRangeMenuAnchor(null);
                openRemoveDialog();
              }}
              sx={{ color: 'error.main' }}
            >
              <DeleteOutlineIcon sx={{ fontSize: 18, mr: 1, color: 'error.main' }} />
              {t('library.withdrawAction')}
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}
      <PublicCropFiltersPopover
        anchorEl={libraryFilterAnchorEl}
        onClose={() => setLibraryFilterAnchorEl(null)}
        filters={libraryFilters}
        onFilterChange={(key, value) => setLibraryFilters((prev) => ({ ...prev, [key]: value }))}
        options={libraryFilterOptions}
        onReset={() => { setLibraryFilters(EMPTY_PUBLIC_CROP_FILTERS); setLibraryFilterAnchorEl(null); }}
      />
      <PublicCropMobileSelectorDialog
          searchActions={<>{libraryFilterButton}<PublicCropBatchSelectButton batch={batch} disabled={importingId !== null} /></>}
          batchActions={<PublicCropBatchActions batch={batch} loading={isCropLoading || loadStatus === 'error'} />}
          batchSelection={batch.selection}
          open={mobileSelectorOpen}
          query={query}
          crops={filteredLibraryCrops}
        loading={isCropLoading}
        error={loadStatus === 'error' ? loadError : ''}
        onRetry={() => { void loadCrops({ preserveExisting: crops.length > 0 }); }}
        selectedCropId={selectedCropId}
        selectedSpeciesViewKey={selectedSpeciesViewKey}
        listRef={cropListRef}
        onClose={() => { batch.clear(); setMobileSelectorOpen(false); }}
        onQueryChange={setQuery}
        onSearchSubmit={handleSearchSubmit}
        onSelect={selectMobileCrop}
        onListScroll={handleCropListScroll}
      />
      {batch.preview && <PublicCropBatchImportDialog open={batch.preview.open} projectId={batch.preview.projectId}
        initialParents={batch.preview.parents} onComplete={() => loadCrops({ preserveExisting: true })}
        onRequestStarted={batch.markPending} onClose={state => {
          if (state === 'pending') batch.deferPending();
          else if (state === 'finished') batch.cancel();
          else batch.closePreview();
        }} />}
      {editDialogOpen && selectedCrop ? (
        <CropForm
          crop={editFormCrop}
          crops={editFormCrops}
          onSave={handleEditSave}
          onCancel={closeEditDialog}
          title={t('library.page.edit.title')}
          variant="publicLibrary"
          hasExternalChanges={hasDescriptionDraftChanges}
          importedCopiesCount={selectedCrop.imported_crops_count}
          publicIdentityReadOnly={!canManageModeratorRequests}
          publicSpecies={selectedCrop.crop_species ? {
            eppoCode: savedSpeciesEppo?.speciesId === selectedCrop.crop_species
              ? savedSpeciesEppo.eppoCode
              : selectedCrop.eppo_code ?? '',
            onEdit: canModeratePublicLibrary ? () => setSpeciesEditorId(selectedCrop.crop_species ?? null) : undefined,
          } : undefined}
          libraryCompanions={selectedCrop.companions}
          extraSections={(
            <MultilingualTextFieldSection
              title={t('form.notes')}
              fieldLabel={t('form.notes')}
              originalLanguageCode={selectedCropOriginalLanguageCode}
              currentLanguageCode={currentLanguageCode}
              originalValue={originalDescriptionDraft}
              translationValue={currentDescriptionDraft}
              translationPlaceholder={t('library.translation.descriptionPlaceholder')}
              onOriginalValueChange={(value) => setDescriptionDrafts((current) => ({
                ...current,
                [selectedCropOriginalLanguageCode]: value,
              }))}
              onTranslationValueChange={(value) => setDescriptionDrafts((current) => ({
                ...current,
                [currentLanguageCode]: value,
              }))}
            />
          )}
        />
      ) : null}
      {translationDialogOpen && selectedCrop ? (
        <PublicCropTranslationDialog
          open={translationDialogOpen}
          crop={selectedCrop}
          language={currentLanguageCode}
          onClose={closeTranslationDialog}
          onSaved={handleTranslationDialogSaved}
        />
      ) : null}
      <FieldProvenanceDialog
        open={provenanceDialogOpen}
        crop={selectedCrop ?? null}
        speciesCrop={!isSpeciesView ? selectedSpeciesCrop : null}
        onClose={() => setProvenanceDialogOpen(false)}
        onSaved={handleProvenanceSaved}
      />
      <CropSpeciesEditDialog
        speciesId={speciesEditorId}
        onClose={() => setSpeciesEditorId(null)}
        onSaved={(species) => setSavedSpeciesEppo({ speciesId: species.id, eppoCode: species.eppo_code ?? '' })}
      />
      <PublicCropSpeciesRelinkDialog
        open={relinkSpeciesDialogOpen}
        crop={selectedCrop ?? null}
        onClose={() => setRelinkSpeciesDialogOpen(false)}
        onRelinked={handleSpeciesRelinked}
        varietyEditable={canManageModeratorRequests}
      />
      <Dialog open={removeDialogOpen} onClose={closeRemoveDialog} maxWidth="sm" fullWidth>
        <Box
          component="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void handleConfirmRemove();
          }}
          sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
        >
          <DialogTitle>
            {removeDialogIsOwn ? t('library.withdrawDialog.title') : t('library.removeDialog.title')}
          </DialogTitle>
          <DialogContent sx={{ pt: 1 }}>
            <Typography variant="body1" color="text.secondary" sx={{ mb: removeDialogIsOwn ? 0 : 2 }}>
              {t(removeDialogIsOwn ? 'library.withdrawDialog.message' : 'library.removeDialog.moderationMessage', {
                name: removeDialogCropName,
              })}
            </Typography>
            {!removeDialogIsOwn ? (
              <FormControl ref={removeReasonFieldRef} fullWidth size="small" required error={removeReasonError}>
                <InputLabel id="public-crop-removal-reason-label">
                  {t('library.removeDialog.reasonLabel')}
                </InputLabel>
                <Select
                  labelId="public-crop-removal-reason-label"
                  value={removeReason}
                  label={t('library.removeDialog.reasonLabel')}
                  disabled={removing}
                  SelectDisplayProps={{
                    'aria-invalid': removeReasonError || undefined,
                    'aria-describedby': removeReasonError ? 'public-crop-removal-reason-error' : undefined,
                  }}
                  onChange={(event) => {
                    setRemoveReason(event.target.value as PublicCropRemovalReason);
                    setRemoveReasonError(false);
                  }}
                >
                  {([
                    'accidental_publication',
                    'test_data',
                    'duplicate',
                    'wrong_mapping',
                    'unlawful_content',
                    'other',
                  ] as PublicCropRemovalReason[]).map((reason) => (
                    <MenuItem key={reason} value={reason}>
                      {t(`library.removeReasons.${reason}`)}
                    </MenuItem>
                  ))}
                </Select>
                {removeReasonError ? (
                  <FormHelperText id="public-crop-removal-reason-error" error>
                    {t('library.removeDialog.reasonRequired')}
                  </FormHelperText>
                ) : null}
              </FormControl>
            ) : null}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
            <Button type="button" variant="outlined" onClick={closeRemoveDialog} disabled={removing}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              type="submit"
              color="error"
              variant="contained"
              disabled={removing}
            >
              {removing
                ? t('library.moderation.saving')
                : removeDialogIsOwn
                  ? t('library.withdrawDialog.confirm')
                  : t('library.removeAction')}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
      {varietyImport ? <PublicCropVarietyImportDialog key={varietyImport.id} parent={varietyImport}
        termsAlreadyAccepted={Boolean(user?.public_library_terms_accepted)} onClose={() => setVarietyImport(null)}
        onWithoutVarieties={(parent) => {
          setVarietyImport(null);
          if (!parent.project_import_status) void performImport(parent.id, getCropTitle(parent, t, language), undefined, parent);
          else void loadCrops({ preserveExisting: true });
        }}
        onComplete={async result => {
          showGlobalSnackbar({ message: t('library.varietyImport.success', { count: result.entries.filter(entry => entry.operation !== 'unchanged').length }), severity: 'success' });
          await loadCrops({ preserveExisting: true });
          await refreshUser();
        }} /> : null}
      {linkImport ? <ExistingCropLinkDialog key={linkImport.publicCrop.id} publicCrop={linkImport.publicCrop}
        candidates={linkImport.candidates} termsAlreadyAccepted={Boolean(user?.public_library_terms_accepted)} onTermsAccepted={refreshUser}
        onClose={() => setLinkImport(null)} onLinked={(importedCrop) => {
          markProjectImport(linkImport.publicCrop.id, importedCrop);
          setLinkImport(null);
          // Reload authoritative status after preserving the existing project row.
          void loadCrops();
          showGlobalSnackbar({ message: t('library.importDecision.success'), severity: 'success' });
        }} /> : null}
      <ImportConflictDialog
        open={importConflict !== null}
        cropName={importConflict?.name ?? ''}
        busy={importingId !== null}
        t={t}
        onCancel={closeImportConflictDialog}
        onUpdate={handleImportConflictUpdate}
        onImportAsNew={handleImportConflictNew}
        allowImportAsNew={importConflict?.allowNew}
        varietyChange={importConflict?.varietyChange ?? null}
      />
    </PageContainer>
  );
}
