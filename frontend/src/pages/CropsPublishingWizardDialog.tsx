import {
  buildKeepOwnValuesSelection,
  getDefaultTargetNotesLanguage,
  splitSyncChoices,
  type PublicCropSyncChoices,
  type PublicCropSyncSubmitResult,
} from '../crops/publicCropSync';
import { wholeWordWrapSx } from '../components/text/wholeWordWrapStyles';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  type AutocompleteInputChangeReason,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  Link,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { PublicLibraryTermsConsent } from '../crops/PublicLibraryTermsConsent';
import { cropSpeciesAPI, cropAPI, publicCropAPI, type Crop } from '../api/api';
import type {
  CropSpecies,
  StagedPlantHealthMapping,
  PublicCrop,
  PublicCropDuplicateCandidate,
  PublicCropNameSuggestion,
  PublishBlockingReason,
  PublishInlineFieldUpdates,
  PublishPublicCropPreview,
  VarietyParentPublicationDecision,
} from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { useTranslation } from '../i18n';
import { FALLBACK_LANGUAGE, normalizeLanguageTag } from '../i18n/languages';
import { PublicCropSyncPanel } from '../crops/PublicCropSyncPanel';
import { usePublicCropSyncPreview } from '../crops/usePublicCropSyncPreview';
import { retiredSpeciesNameMessage } from '../crops/speciesProposalErrors';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import {
  buildPublishVarietyCandidates,
  getPublishableVarieties,
  type PublishVarietySelection,
} from '../crops/publishVarieties';
import { CropSpeciesPicker } from '../crops/CropSpeciesPicker';
import { PlantHealthPublicationPanel } from '../crops/PlantHealthPublicationPanel';
import { PublishTimingGapsPanel } from '../crops/PublishTimingGapsPanel';
import {
  INLINE_REQUIRED_FIELD_KEYS,
  parsePublishInlineFields,
  type PublishInlineFieldDrafts,
  type PublishInlineFieldKey,
} from '../crops/publishInlineFields';
import { describePublishBlockingReasons } from '../crops/publishChecks';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { findSpeciesGroupByName } from '../crops/speciesGroups';
import { cropGrowthDurationTypes } from '../crops/growthDurations';
import { useCropSpeciesSearch } from '../crops/useCropSpeciesSearch';
import { useSpeciesGroups } from '../crops/useSpeciesGroups';
import { normalizeCropIdentityValue } from '../crops/cropIdentity';
import {
  getCropSpeciesDisplayName,
  getCropSpeciesOptionLabel,
  getCropSpeciesResultLabel,
  getCropSpeciesSearchNames,
  normalizeCropSpeciesSearchValue,
} from '../crops/cropSpeciesMatching';
import { useContributorTrustEnabled } from '../crop-library/contributorTrust';
import { PublicCropNameHintList } from '../crop-library/components/PublicCropNameHintList';
import { ContributorSourceSection } from '../crops/ContributorSourceSection';
import {
  buildContributorProposedProvenance,
  contributedGroupsForCrop,
  contributedGroupsForFields,
  createEmptyContributorSourcesState,
  validateContributorSourcesState,
  type ContributorSourcesState,
} from '../crop-library/contributorSources';
import { ReservedWidthLabel } from '../components/buttons/ReservedWidthLabel';
import { resolveCropLibraryAction, type CropLibraryActionKind } from '../crops/cropLibraryAction';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';

interface CropsPublishingWizardDialogProps {
  open: boolean;
  crop: Crop | undefined;
  /**
   * The project's Sorten belonging to `crop`'s Kultur group, offered for
   * co-publication. Empty for a Sorte publish — a Sorte has no Sorten of its
   * own — which keeps the dialog exactly as it was for those crops.
   */
  varieties?: Crop[];
  projectCrops?: Crop[];
  termsAlreadyAccepted: boolean;
  publishing: boolean;
  onClose: () => void;
  onExited?: () => void;
  onCropMapped?: (crop: Crop) => void;
  onPublish: (data: {
    acceptedPublicLibraryTerms: boolean;
    cropSpeciesId?: number;
    originalLanguageCode: string;
    publishAsGeneral?: boolean;
    varieties?: PublishVarietySelection[];
    varietyParent?: VarietyParentPublicationDecision;
    healthMappings?: StagedPlantHealthMapping[];
    fieldUpdates?: PublishInlineFieldUpdates;
    cropUpdatedAt?: string;
    proposedProvenance?: Record<string, import('../api/types').PublicCropProposedProvenance>;
    /** The contributor's explanation why a suggested entry is a distinct cultivar (#2421). */
    proposalReason?: string;
    onError?: (message: string, code?: string) => void;
  }) => void | Promise<boolean>;
  /**
   * Confirms linking a general Kultur to a foreign duplicate candidate found
   * by the blocking duplicate check. Unlike `onPublish`, this is awaited: the
   * dialog stays open and shows the confirmation view again (with a refreshed
   * duplicate list) if the backend rejects the link, e.g. because the
   * candidate was withdrawn between preview and confirm.
   */
  onLinkPublicCrop: (data: {
    acceptedPublicLibraryTerms: boolean;
    cropSpeciesId?: number;
    originalLanguageCode: string;
    publicCropId: number;
    /** The entry version the per-field choice was made against. */
    baseVersion: number;
    cropUpdatedAt?: string;
    /** Fields that take the entry's value, applied together with the link. */
    pullFields: string[];
    pinFields?: string[];
    /** Legacy payload field; initial linking always sends an empty list. */
    pushFields: string[];
    varieties?: PublishVarietySelection[];
    healthMappings?: StagedPlantHealthMapping[];
  }) => Promise<boolean>;
  /**
   * Syncs an already linked crop with its entry ("Mit Kulturbibliothek
   * abgleichen"). Awaited like `onLinkPublicCrop`: on failure the dialog
   * stays open with its decisions; stale library versions reload the differences.
   */
  onSyncPublicCrop: (data: {
    acceptedPublicLibraryTerms: boolean;
    publicCropId: number;
    baseVersion: number;
    pullFields: string[];
    pushFields: string[];
    /** Fields kept locally ("Nur lokal"). */
    pinFields: string[];
    healthMappings?: StagedPlantHealthMapping[];
    cropUpdatedAt?: string;
    proposedProvenance?: Record<string, import('../api/types').PublicCropProposedProvenance>;
    notesLanguageCode?: string;
  }) => Promise<PublicCropSyncSubmitResult>;
}

const EMPTY_REQUIRED_FIELDS: PublishPublicCropPreview['missing_required_fields'] = [];
const EMPTY_DUPLICATES: PublishPublicCropPreview['duplicates'] = [];
const EMPTY_NAME_SUGGESTIONS: PublicCropNameSuggestion[] = [];
const DISTINCT_REASON_MAX_LENGTH = 200;
const EMPTY_VARIETIES: Crop[] = [];
const DETAILED_BLOCKING_REASONS: ReadonlySet<PublishBlockingReason> = new Set(['missing_required_fields', 'duplicates']);

type GapFieldItem = PublishPublicCropPreview['missing_required_fields'][number];

const mergeGapFields = (
  existing: readonly GapFieldItem[],
  incoming: readonly GapFieldItem[],
): GapFieldItem[] => {
  if (!incoming.length) return [...existing];
  const seen = new Set(existing.map((item) => item.field));
  const additions = incoming.filter((item) => !seen.has(item.field));
  return additions.length ? [...existing, ...additions] : [...existing];
};

const getPublicCropOptionLabel = (option: PublicCrop): string => {
  const name = option.display_name || option.crop_species_name || option.name;
  return option.variety ? `${name} · ${option.variety}` : name;
};

export function CropsPublishingWizardDialog({
  open,
  crop,
  varieties = EMPTY_VARIETIES,
  projectCrops = EMPTY_VARIETIES,
  termsAlreadyAccepted,
  publishing,
  onClose,
  onExited,
  onPublish,
  onLinkPublicCrop,
  onSyncPublicCrop,
}: CropsPublishingWizardDialogProps) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const contributorTrustEnabled = useContributorTrustEnabled();
  const dialogProps = { open, maxWidth: 'sm' as const, fullWidth: true, slotProps: { transition: { onExited } } };
  const originalLanguageCode = normalizeLanguageTag(i18n.resolvedLanguage ?? i18n.language) ?? FALLBACK_LANGUAGE;
  const [selectedSpecies, setSelectedSpecies] = useState<CropSpecies | null>(null);
  const [publicCropOptions, setPublicCropOptions] = useState<PublicCrop[]>([]);
  const [selectedPublicCrop, setSelectedPublicCrop] = useState<PublicCrop | null>(null);
  const [publicCropInput, setPublicCropInput] = useState('');
  const [manualSpeciesChoice, setManualSpeciesChoice] = useState(false);
  const [entryLookupKey, setEntryLookupKey] = useState('');
  const [entryLookupRetry, setEntryLookupRetry] = useState(0);
  const [acceptedLicense, setAcceptedLicense] = useState(false);
  const [validationResult, setValidationResult] = useState<PublishPublicCropPreview | null>(null);
  const [validationLoading, setValidationLoading] = useState(false);
  const [inlineFieldDrafts, setInlineFieldDrafts] = useState<PublishInlineFieldDrafts>({});
  const [rememberedRequiredFields, setRememberedRequiredFields] = useState<GapFieldItem[]>([]);
  const [healthMappingBusy, setHealthMappingBusy] = useState(false);
  const [healthMappings, setHealthMappings] = useState<StagedPlantHealthMapping[]>([]);
  const [showLicenseConfirmation, setShowLicenseConfirmation] = useState(false);
  const [speciesInputValue, setSpeciesInputValue] = useState(crop?.name ?? '');
  // What the species field searches for. Follows the user's typing only:
  // picking an option writes its label into the field, and searching for
  // that label would replace the list the user just picked from.
  const [speciesSearchQuery, setSpeciesSearchQuery] = useState(crop?.name ?? '');
  const [proposedSpeciesName, setProposedSpeciesName] = useState<string | null>(null);
  // Set while the user picked "propose this as a new species" but nothing has
  // been sent yet — the dialog's main button submits it (see handlePublish).
  const [pendingSpeciesProposalName, setPendingSpeciesProposalName] = useState<string | null>(null);
  const [proposingSpecies, setProposingSpecies] = useState(false);
  const [proposeSpeciesError, setProposeSpeciesError] = useState('');
  const [generalNoticeDismissed, setGeneralNoticeDismissed] = useState(false);
  // Sorten are published along by default, so only the exceptions are tracked.
  const [deselectedVarietyIds, setDeselectedVarietyIds] = useState<Set<number>>(new Set());
  // Whether the public entries the Sorten are matched against have arrived.
  // Their absence is not the same as "no conflicts": a pending or failed
  // lookup would silently offer every Sorte as new.
  const [varietyLookupSettled, setVarietyLookupSettled] = useState(false);
  const [varietyLookupFailed, setVarietyLookupFailed] = useState(false);
  // Set once the user picks "Mit diesem Eintrag verknüpfen" on a blocking
  // duplicate candidate; switches the dialog into the link-confirmation view.
  const [showLinkConfirmation, setShowLinkConfirmation] = useState(false);
  const [linkConfirmLoadingId, setLinkConfirmLoadingId] = useState<number | null>(null);
  const [linkConfirmError, setLinkConfirmError] = useState('');
  const [distinctReason, setDistinctReason] = useState('');
  // Whether the "Verknüpfen" submit itself is in flight, separate from
  // `publishing` (which the parent also uses for the ordinary publish flow).
  const [linkConfirmSubmitting, setLinkConfirmSubmitting] = useState(false);
  const speciesInputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const licenseCheckboxRef = useRef<HTMLInputElement | null>(null);
  const licenseContainerRef = useRef<HTMLDivElement | null>(null);
  const publishSubmittingRef = useRef(false);
  const syncSubmittingRef = useRef(false);
  const linkConfirmSubmittingRef = useRef(false);
  const [syncSubmitting, setSyncSubmitting] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [notesTargetLanguageChoice, setNotesTargetLanguageChoice] = useState<string | null>(null);
  const [sourceState, setSourceState] = useState<ContributorSourcesState>(createEmptyContributorSourcesState);
  const [syncSourceExpanded, setSyncSourceExpanded] = useState(false);
  const [showSpeciesError, setShowSpeciesError] = useState(false);
  const [showInlineRequiredErrors, setShowInlineRequiredErrors] = useState(false);
  const [showSourceErrors, setShowSourceErrors] = useState(false);
  const [showConsentError, setShowConsentError] = useState(false);
  const [focusInvalidRequest, setFocusInvalidRequest] = useState(0);
  const [focusConsentRequest, setFocusConsentRequest] = useState(0);
  const [parentContext, setParentContext] = useState<{ key: string; preview: PublishPublicCropPreview | null }>();
  const [parentContextRetry, setParentContextRetry] = useState(0);
  const ownedPublicCropId = crop?.owned_public_crop_id ?? null;
  // A crop connected to an entry (its own, or one it was imported from or
  // linked to) is not published again: the wizard becomes the field-by-field
  // sync with that entry ("Mit Kulturbibliothek abgleichen").
  const linkedPublicCropId = ownedPublicCropId ?? crop?.source_public_crop ?? null;
  const isSyncFlow = Boolean(linkedPublicCropId);
  // The state whose action opened the dialog names it. Kept until the next
  // opening, so a saved crop does not rename the dialog while it closes.
  const [opening, setOpening] = useState<{ open: boolean; kind?: CropLibraryActionKind }>({ open: false });
  if (opening.open !== open) {
    setOpening({ open, kind: open ? resolveCropLibraryAction(crop).kind : opening.kind });
  }
  const isCropLevelPublish = !crop?.variety?.trim();
  const localParent = isCropLevelPublish ? undefined : projectCrops.find(candidate => (
    crop?.general_crop ? candidate.id === crop.general_crop
      : !crop?.crop_species && !candidate.crop_species && !candidate.variety?.trim()
        && normalizeCropIdentityValue(candidate.name) === normalizeCropIdentityValue(crop?.name)
  ));
  const hasProjectParent = Boolean(!isCropLevelPublish && (crop?.general_crop || localParent));
  const contextSpeciesId = selectedSpecies?.id;
  const parentContextKey = JSON.stringify([crop?.id, crop?.updated_at, contextSpeciesId, originalLanguageCode, parentContextRetry]);
  const currentParentContext = parentContext?.key === parentContextKey ? parentContext : undefined;
  const publicationParent = currentParentContext?.preview?.variety_parent;
  const parentEntry = publicationParent?.library_entry;
  const parentAlreadyLinked = publicationParent?.already_linked ?? Boolean(localParent?.source_public_crop);
  const parentSpeciesId = parentAlreadyLinked ? parentEntry?.crop_species : undefined;
  const verifyingParent = hasProjectParent && !currentParentContext;
  const parentContextFailed = hasProjectParent && currentParentContext?.preview === null;

  useEffect(() => {
    if (!open) {
      queueMicrotask(() => setParentContext(undefined));
      return;
    }
    if (isSyncFlow || !crop?.id || !hasProjectParent) return;
    let current = true;
    cropAPI.publishPreview(crop.id, {
      crop_species_id: contextSpeciesId,
      original_language_code: originalLanguageCode,
    }).then(({ data }) => {
      if (current) setParentContext({ key: parentContextKey, preview: data });
    }).catch(() => {
      if (current) setParentContext({ key: parentContextKey, preview: null });
    });
    return () => { current = false; };
  }, [contextSpeciesId, crop?.id, hasProjectParent, isSyncFlow, open, originalLanguageCode, parentContextKey]);

  const {
    results: speciesSearchResults,
    loading: speciesLoading,
    hasMore: speciesSearchHasMore,
  } = useCropSpeciesSearch(
    speciesSearchQuery,
    open && !isSyncFlow && !parentAlreadyLinked,
    { excludeSpeciesGroups: true },
  );
  const { speciesGroups } = useSpeciesGroups(open && !isSyncFlow && !parentAlreadyLinked);
  const matchedSpeciesGroup = useMemo(
    () => (selectedSpecies ? null : findSpeciesGroupByName(speciesInputValue, speciesGroups)),
    [selectedSpecies, speciesGroups, speciesInputValue],
  );
  // A species the user just proposed is `status=proposed`, so a non-moderator's
  // own search never finds it again (the search endpoint only surfaces
  // published species to non-moderators) — this keeps it selectable for the
  // rest of this publish attempt anyway, mirroring the old full-list picker's
  // `addSpecies`. Reset whenever the dialog reopens.
  const [proposedSpeciesOverride, setProposedSpeciesOverride] = useState<CropSpecies | null>(null);
  const species = useMemo(() => {
    if (!proposedSpeciesOverride) return speciesSearchResults;
    return speciesSearchResults.some((item) => item.id === proposedSpeciesOverride.id)
      ? speciesSearchResults
      : [proposedSpeciesOverride, ...speciesSearchResults];
  }, [proposedSpeciesOverride, speciesSearchResults]);
  const publishableVarieties = useMemo(() => getPublishableVarieties(varieties), [varieties]);
  const automaticSpecies = useMemo(() => {
    if (manualSpeciesChoice || selectedSpecies || speciesLoading || isSyncFlow || parentAlreadyLinked) return null;
    const assigned = speciesSearchResults.find((item) => item.id === crop?.crop_species && item.status === 'published');
    if (assigned && !hasProjectParent) return assigned;
    if (speciesSearchHasMore || (crop?.crop_species && !hasProjectParent)) return null;
    const name = normalizeCropSpeciesSearchValue(localParent?.name ?? crop?.name);
    const matches = speciesSearchResults.filter((item) => item.status === 'published'
      && getCropSpeciesSearchNames(item).some((alias) => normalizeCropSpeciesSearchValue(alias) === name));
    return matches.length === 1 ? matches[0] : null;
  }, [crop?.crop_species, crop?.name, hasProjectParent, isSyncFlow, localParent?.name, manualSpeciesChoice, parentAlreadyLinked, selectedSpecies,
    speciesLoading, speciesSearchHasMore, speciesSearchResults]);
  const lookupSpecies = selectedSpecies ?? automaticSpecies;
  const entryRequestKey = JSON.stringify([crop?.id, crop?.updated_at, lookupSpecies?.id, crop?.variety, entryLookupRetry]);

  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setAcceptedLicense(false);
      setHealthMappings([]);
      setInlineFieldDrafts({});
      setRememberedRequiredFields([]);
      setShowLicenseConfirmation(false);
      // Resolve the species afresh on each opening; publication and linking
      // still require final confirmation.
      setSelectedSpecies(null);
      setManualSpeciesChoice(false);
      setEntryLookupKey('');
      setProposedSpeciesOverride(null);
      setSpeciesInputValue(localParent?.name ?? crop?.name ?? '');
      setSpeciesSearchQuery(localParent?.name ?? crop?.name ?? '');
      // Unless earlier health mappings need attention, focus opens the
      // picker with results for the crop's own name.
      setProposedSpeciesName(null);
      setPendingSpeciesProposalName(null);
      setProposeSpeciesError('');
      setGeneralNoticeDismissed(false);
      setValidationResult(null);
      setPublicCropInput(crop?.name ?? '');
      setSelectedPublicCrop(null);
      setDeselectedVarietyIds(new Set());
      setVarietyLookupSettled(false);
      setVarietyLookupFailed(false);
      setShowLinkConfirmation(false);
      setLinkConfirmLoadingId(null);
      setLinkConfirmError('');
      setLinkConfirmSubmitting(false);
      setDistinctReason('');
      setSyncSubmitting(false);
      setSyncError('');
      setNotesTargetLanguageChoice(null);
      setSourceState(createEmptyContributorSourcesState());
      setSyncSourceExpanded(false);
      setShowSpeciesError(false);
      setShowInlineRequiredErrors(false);
      setShowSourceErrors(false);
      setShowConsentError(false);
      publishSubmittingRef.current = false;
      syncSubmittingRef.current = false;
      linkConfirmSubmittingRef.current = false;
    });
  }, [crop?.id, crop?.name, crop?.variety, localParent?.name, open]);

  useEffect(() => {
    if (focusInvalidRequest === 0) return;
    focusFirstInvalidField([findFirstInvalidControl(formRef.current)]);
  }, [focusInvalidRequest]);

  useEffect(() => {
    if (focusConsentRequest === 0) return;
    focusFirstInvalidField([
      { focusTarget: licenseCheckboxRef.current, scrollTarget: licenseContainerRef.current },
    ]);
  }, [focusConsentRequest]);

  useEffect(() => {
    if (!open || !linkedPublicCropId) return;
    let cancelled = false;
    publicCropAPI.get(linkedPublicCropId)
      .then((response) => {
        if (cancelled) return;
        setSelectedPublicCrop(response.data);
        setPublicCropInput(getPublicCropOptionLabel(response.data));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [linkedPublicCropId, open]);

  const mappingSourceId = crop?.plant_health == null && crop?.general_crop ? crop.general_crop : crop?.id;
  const currentHealthMappings = useMemo(() => healthMappings.filter(item => item.crop_id === mappingSourceId), [healthMappings, mappingSourceId]);
  const updateHealthMapping = (mapping: StagedPlantHealthMapping) => {
    setHealthMappings(previous => [...previous.filter(item => item.crop_id !== mapping.crop_id), ...(mapping.mappings.length ? [mapping] : [])]);
    setValidationResult(null);
  };

  const syncPreview = usePublicCropSyncPreview(
    crop?.id,
    isSyncFlow ? linkedPublicCropId : selectedPublicCrop?.id,
    open && (isSyncFlow || (showLinkConfirmation && Boolean(selectedPublicCrop))),
    true,
    currentHealthMappings,
    crop?.updated_at,
    !isSyncFlow,
    false,
    isSyncFlow,
  );
  const loadParentPreview = Boolean(
    open && !isSyncFlow && selectedSpecies && publicationParent && !parentAlreadyLinked && parentEntry?.available,
  );
  const parentComparison = usePublicCropSyncPreview(
    publicationParent?.id,
    parentEntry?.id,
    loadParentPreview,
    false,
    currentHealthMappings.filter(mapping => mapping.crop_id === publicationParent?.id),
    publicationParent?.updated_at,
  );
  const parentSelection = useMemo(
    () => buildKeepOwnValuesSelection(parentComparison.preview?.changes ?? []),
    [parentComparison.preview],
  );

  useEffect(() => {
    // A crop-level publish has no variety field of its own, but its Sorten
    // still need the species' public entries to spot name conflicts.
    if (isSyncFlow || parentAlreadyLinked) return undefined;
    if (!open) return undefined;
    const searchTerm = lookupSpecies?.name.trim() || crop?.name.trim() || '';
    if (!searchTerm) {
      queueMicrotask(() => setPublicCropOptions([]));
      return undefined;
    }
    // A species switch invalidates the previous species' entries, so the
    // Sorten must not be matched against them while the new list is loading.
    queueMicrotask(() => {
      setVarietyLookupSettled(false);
      setVarietyLookupFailed(false);
      setPublicCropOptions([]);
    });

    let cancelled = false;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      const loadEntries = async () => {
        const entries: PublicCrop[] = [];
        for (let page = 1; ; page += 1) {
          const response = await publicCropAPI.list({
            ...(lookupSpecies || crop?.crop_species
              ? { crop_species: lookupSpecies?.id ?? crop?.crop_species ?? undefined }
              : { q: searchTerm }),
            page_size: 200,
            ...(page > 1 ? { page } : {}),
          }, abortController.signal);
          if (cancelled) return [];
          entries.push(...response.data.results);
          if (!response.data.next) return entries;
        }
      };
      loadEntries()
        .then((entries) => {
          if (cancelled) return;
          const filtered = entries.filter((entry) => (
            !lookupSpecies || entry.crop_species === lookupSpecies.id
          ));
          setPublicCropOptions(filtered);
          setVarietyLookupSettled(true);
          setEntryLookupKey(entryRequestKey);
          const variety = normalizeCropSpeciesSearchValue(crop?.variety);
          const matches = lookupSpecies ? filtered.filter((entry) => entry.status === 'published'
            && normalizeCropSpeciesSearchValue(entry.variety) === variety) : [];
          setSelectedPublicCrop(matches.length === 1 ? matches[0] : null);
        })
        .catch(() => {
          if (cancelled || abortController.signal.aborted) return;
          setPublicCropOptions([]);
          setVarietyLookupSettled(true);
          setVarietyLookupFailed(true);
          setSelectedPublicCrop(null);
          setEntryLookupKey(entryRequestKey);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [crop?.name, crop?.crop_species, crop?.variety, isSyncFlow, open, lookupSpecies, entryRequestKey, parentAlreadyLinked]);

  useEffect(() => {
    if (!open || !automaticSpecies || entryLookupKey !== entryRequestKey) return;
    if (hasProjectParent && publicCropOptions.filter((entry) => entry.status === 'published' && !entry.variety?.trim()).length !== 1) return;
    queueMicrotask(() => {
      setManualSpeciesChoice(true);
      setSelectedSpecies(automaticSpecies);
      setSpeciesInputValue(getCropSpeciesResultLabel(automaticSpecies, originalLanguageCode).label);
      setShowLinkConfirmation(Boolean(selectedPublicCrop));
    });
  }, [automaticSpecies, entryLookupKey, entryRequestKey, hasProjectParent, open, originalLanguageCode, publicCropOptions, selectedPublicCrop]);

  const entryLookupPending = Boolean(selectedSpecies) && entryLookupKey !== entryRequestKey;
  const entryLookupBlocked = Boolean(selectedSpecies) && (entryLookupPending || varietyLookupFailed);
  const checkingAutomaticLink = !manualSpeciesChoice
    && (speciesLoading || (automaticSpecies && entryLookupKey !== entryRequestKey));

  const parsedInlineFields = useMemo(
    () => parsePublishInlineFields(inlineFieldDrafts, t),
    [inlineFieldDrafts, t],
  );
  const hasInlineFieldUpdates = Object.keys(parsedInlineFields.updates).length > 0;
  const serializedInlineUpdates = useMemo(
    () => JSON.stringify(parsedInlineFields.updates),
    [parsedInlineFields.updates],
  );
  const serializedHealthMappings = useMemo(
    () => JSON.stringify(currentHealthMappings),
    [currentHealthMappings],
  );
  const previewSpeciesId = parentSpeciesId ?? selectedSpecies?.id;
  const hasInlineDraftKeys = Object.keys(inlineFieldDrafts).length > 0;

  useEffect(() => {
    if (
      !open
      || isSyncFlow
      || showLinkConfirmation
      || Boolean(selectedPublicCrop)
      || !crop?.id
      || checkingAutomaticLink
      || verifyingParent
    ) {
      return undefined;
    }
    let cancelled = false;
    const updates = JSON.parse(serializedInlineUpdates) as PublishInlineFieldUpdates;
    const mappings = JSON.parse(serializedHealthMappings) as StagedPlantHealthMapping[];
    const hasUpdates = Object.keys(updates).length > 0;
    const runCheck = () => {
      setValidationLoading(true);
      cropAPI.publishPreview(crop.id!, {
        ...(previewSpeciesId !== undefined ? { crop_species_id: previewSpeciesId } : {}),
        original_language_code: originalLanguageCode,
        ...(isCropLevelPublish ? { publish_as_general: true } : {}),
        ...(mappings.length ? { plant_health_mappings: mappings, expected_updated_at: crop.updated_at } : {}),
        ...(hasUpdates ? { field_updates: updates } : {}),
      })
        .then((response) => {
          if (cancelled) return;
          setValidationResult(response.data);
          setRememberedRequiredFields((prev) => mergeGapFields(prev, response.data.missing_required_fields ?? EMPTY_REQUIRED_FIELDS));
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setValidationLoading(false);
        });
    };

    if (!hasInlineDraftKeys) {
      queueMicrotask(() => {
        if (!cancelled) runCheck();
      });
      return () => {
        cancelled = true;
      };
    }

    const timeoutId = window.setTimeout(runCheck, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [
    checkingAutomaticLink,
    crop?.id,
    crop?.updated_at,
    hasInlineDraftKeys,
    isCropLevelPublish,
    isSyncFlow,
    open,
    originalLanguageCode,
    previewSpeciesId,
    selectedPublicCrop,
    serializedHealthMappings,
    serializedInlineUpdates,
    showLinkConfirmation,
    verifyingParent,
  ]);

  const missingRequiredFields = validationResult?.missing_required_fields ?? EMPTY_REQUIRED_FIELDS;
  const displayedRequiredFields = useMemo(
    () => mergeGapFields(rememberedRequiredFields, missingRequiredFields),
    [missingRequiredFields, rememberedRequiredFields],
  );
  const duplicates = validationResult?.duplicates ?? EMPTY_DUPLICATES;
  const nameSuggestions = validationResult?.name_suggestions ?? EMPTY_NAME_SUGGESTIONS;
  const typeNameMatch = validationResult?.type_name_match ?? null;
  const typeNameSpeciesName = selectedSpecies
    ? getCropSpeciesDisplayName(selectedSpecies, originalLanguageCode)
    : validationResult?.crop_species?.display_name || validationResult?.crop_species?.name || '';
  // Advisory hints never block; an exact duplicate is the louder warning.
  const showNameHints = !selectedPublicCrop && duplicates.length === 0
    && (nameSuggestions.length > 0 || typeNameMatch !== null);
  const licenseAccepted = termsAlreadyAccepted || acceptedLicense;
  const speciesNotYetChosen = !parentSpeciesId && !selectedSpecies;
  const rawBlockingReasons = validationResult?.blocking_reasons ?? [];
  const effectiveBlockingReasons = speciesNotYetChosen
    ? rawBlockingReasons.filter((reason) => reason !== 'missing_crop_species')
    : rawBlockingReasons;
  const hasVisibleValidationIssues = displayedRequiredFields.length > 0 || duplicates.length > 0;
  const isBlockedByValidation = !selectedPublicCrop && (
    parsedInlineFields.hasErrors
    || (validationResult !== null && (
      speciesNotYetChosen
        ? (
          missingRequiredFields.length > 0
          || duplicates.length > 0
          || effectiveBlockingReasons.length > 0
        )
        : !validationResult.can_publish
    ))
  );
  // Missing fields and duplicates have their own detailed alerts below; any
  // other reason (e.g. a species rejected meanwhile) still has to be named.
  const otherBlockingMessages = useMemo(() => (
    isBlockedByValidation && validationResult
      ? describePublishBlockingReasons(
        validationResult,
        t,
        effectiveBlockingReasons.filter((reason) => !DETAILED_BLOCKING_REASONS.has(reason)),
      )
      : []
  ), [effectiveBlockingReasons, isBlockedByValidation, t, validationResult]);
  const varietyCandidates = useMemo(
    () => buildPublishVarietyCandidates(publishableVarieties, publicCropOptions),
    [publicCropOptions, publishableVarieties],
  );
  // Co-publishing Sorten belongs to the initial publication of a Kultur; a
  // sync with an already connected entry keeps its existing scope.
  const showVarietySelection = !isSyncFlow && varietyCandidates.length > 0;
  // Nothing may be published while the entries the Sorten are compared against
  // are still on their way — until then "no conflict" only means "not known yet".
  const varietyConflictsPending = showVarietySelection && Boolean(selectedSpecies) && !varietyLookupSettled;
  const selectedVarieties = useMemo<PublishVarietySelection[]>(
    () => (showVarietySelection
      ? varietyCandidates
        .filter((candidate) => !deselectedVarietyIds.has(candidate.cropId))
        .map((candidate) => ({
          cropId: candidate.cropId,
          publicCropId: candidate.existingPublicCrop?.id ?? null,
          ...(candidate.crop.updated_at ? { cropUpdatedAt: candidate.crop.updated_at } : {}),
          ...(candidate.existingPublicCrop ? { baseVersion: candidate.existingPublicCrop.version } : {}),
          ...(healthMappings.some(mapping => mapping.crop_id === candidate.cropId) ? {
            healthMappings: healthMappings.filter(mapping => mapping.crop_id === candidate.cropId),
          } : {}),
        }))
      : []),
    [deselectedVarietyIds, showVarietySelection, varietyCandidates, healthMappings],
  );
  const toggleVariety = (cropId: number) => {
    setDeselectedVarietyIds((previous) => {
      const next = new Set(previous);
      if (next.has(cropId)) {
        next.delete(cropId);
      } else {
        next.add(cropId);
      }
      return next;
    });
  };
  const isProposingNewSpecies = Boolean(pendingSpeciesProposalName);
  const shouldShowProposedSpeciesNotice = Boolean(proposedSpeciesName) && !validationLoading && !isBlockedByValidation;

  const handleInlineFieldChange = (field: PublishInlineFieldKey, value: string) => {
    setInlineFieldDrafts((previous) => ({ ...previous, [field]: value }));
  };

  const resetValidationResult = () => {
    setValidationResult(null);
  };

  const handleSpeciesChange = (value: CropSpecies | null) => {
    setManualSpeciesChoice(true);
    setSelectedSpecies(value);
    if (value) setShowSpeciesError(false);
    setEntryLookupRetry((retry) => retry + 1);
    setSelectedPublicCrop(null);
    setProposedSpeciesName(null);
    resetValidationResult();
  };

  // Only entering propose mode resets the wizard's species-derived state:
  // the picker also reports `null` on every keystroke, which must not keep
  // wiping the validation result while the user is still typing.
  const handleSpeciesProposalNameChange = (name: string | null) => {
    setManualSpeciesChoice(true);
    setPendingSpeciesProposalName(name);
    if (!name) return;
    setShowSpeciesError(false);
    setSelectedSpecies(null);
    setSelectedPublicCrop(null);
    setProposedSpeciesName(null);
    resetValidationResult();
  };

  const handleSpeciesInputChange = (value: string, reason?: AutocompleteInputChangeReason) => {
    if (reason === 'reset' && !value && !selectedSpecies) return;
    setProposeSpeciesError('');
    setSpeciesInputValue(value);
    if (reason === 'input' || reason === 'clear') {
      setManualSpeciesChoice(true);
      setSpeciesSearchQuery(value);
    }
  };

  const handleProposeSpecies = async (name: string): Promise<CropSpecies | null> => {
    const trimmedName = name.trim();
    if (!trimmedName) return null;
    setProposingSpecies(true);
    setProposeSpeciesError('');
    try {
      const response = await cropSpeciesAPI.propose(trimmedName, originalLanguageCode);
      const created = response.data;
      // Make the pending species immediately usable for this publish attempt
      // instead of leaving the user stuck until a moderator reviews it — the
      // backend accepts `proposed` species as a publish target (see
      // resolve_publishing_crop_species), and the variety becomes fully
      // official automatically once the species is approved.
      setProposedSpeciesOverride(created);
      setSelectedSpecies(created);
      setSpeciesInputValue(getCropSpeciesOptionLabel(created));
      setSelectedPublicCrop(null);
      setPendingSpeciesProposalName(null);
      resetValidationResult();
      setProposedSpeciesName(getCropSpeciesOptionLabel(created));
      return created;
    } catch (error) {
      setProposeSpeciesError(retiredSpeciesNameMessage(error, t)
        ?? extractApiErrorMessage(error, t, t('library.publishWizard.proposeSpeciesError')));
      return null;
    } finally {
      setProposingSpecies(false);
    }
  };

  // Shared with the link-confirmation flow's "back to warning" path, which
  // re-runs this after a rejected link so a withdrawn candidate disappears.
  const runPublishPreview = async (
    cropSpeciesId: number,
  ): Promise<PublishPublicCropPreview | null> => {
    if (!crop?.id) return null;
    setValidationLoading(true);
    try {
      const response = await cropAPI.publishPreview(crop.id, {
        crop_species_id: cropSpeciesId,
        original_language_code: originalLanguageCode,
        ...(isCropLevelPublish ? { publish_as_general: true } : {}),
        ...(currentHealthMappings.length ? { plant_health_mappings: currentHealthMappings, expected_updated_at: crop.updated_at } : {}),
        ...(hasInlineFieldUpdates ? { field_updates: parsedInlineFields.updates } : {}),
      });
      setValidationResult(response.data);
      setRememberedRequiredFields((prev) => mergeGapFields(prev, response.data.missing_required_fields ?? EMPTY_REQUIRED_FIELDS));
      return response.data;
    } catch (error) {
      setSyncError(extractApiErrorMessage(error, t, t('library.publishError')));
      return null;
    } finally {
      setValidationLoading(false);
    }
  };

  const handleLinkDuplicate = async (candidate: Pick<PublicCropDuplicateCandidate, 'id'>) => {
    setLinkConfirmError('');
    setLinkConfirmLoadingId(candidate.id);
    try {
      const response = await publicCropAPI.get(candidate.id);
      setSelectedPublicCrop(response.data);
      setShowLinkConfirmation(true);
    } catch (error) {
      setLinkConfirmError(extractApiErrorMessage(error, t, t('library.publishWizard.linkConfirm.loadError')));
    } finally {
      setLinkConfirmLoadingId(null);
    }
  };

  const handleCancelLinkConfirmation = () => {
    setShowLinkConfirmation(false);
    setManualSpeciesChoice(true);
    if (validationResult?.duplicates.length || validationResult?.name_suggestions?.length) {
      setSelectedPublicCrop(null);
    }
    setLinkConfirmError('');
    setShowLicenseConfirmation(false);
  };

  const { selection: syncSelection } = syncPreview;
  const syncPreviewLoaded = syncPreview.preview !== null;
  const loadedNotesLanguageCode = normalizeLanguageTag(syncPreview.preview?.notes_language_code) ?? '';
  const notesSyncChange = syncPreview.preview?.changes.find((change) => change.field === 'notes');
  const defaultNotesTargetLanguage = getDefaultTargetNotesLanguage({
    loadedText: notesSyncChange?.public_value,
    editedText: notesSyncChange?.local_value,
    loadedLanguageCode: loadedNotesLanguageCode,
    uiLanguageCode: originalLanguageCode,
  });
  const previewContributedGroups = (
    validationResult?.contributed_provenance_groups
    ?? currentParentContext?.preview?.contributed_provenance_groups
  );
  const publishSourceGroups = useMemo(
    () => contributedGroupsForCrop(crop, parsedInlineFields.updates, {
      publishAsGeneral: isCropLevelPublish,
      backendGroupKeys: previewContributedGroups,
    }),
    [crop, isCropLevelPublish, parsedInlineFields.updates, previewContributedGroups],
  );
  const syncSourceGroups = useMemo(
    () => contributedGroupsForFields(syncSelection.pushFields),
    [syncSelection.pushFields],
  );
  const activeSourceGroups = isSyncFlow ? syncSourceGroups : publishSourceGroups;
  const sourceValidation = useMemo(
    () => validateContributorSourcesState(sourceState, activeSourceGroups, t),
    [activeSourceGroups, sourceState, t],
  );

  const nonInlineMissingRequiredFields = missingRequiredFields.filter(
    (item) => !INLINE_REQUIRED_FIELD_KEYS.has(item.field),
  );
  const inlineMissingRequiredFields = missingRequiredFields.filter(
    (item) => INLINE_REQUIRED_FIELD_KEYS.has(item.field),
  );
  const hasNonInlineBlockingIssues = !selectedPublicCrop && validationResult !== null && (
    duplicates.length > 0
    || otherBlockingMessages.length > 0
    || nonInlineMissingRequiredFields.length > 0
  );
  const showPublishSourceSection = !selectedPublicCrop && publishSourceGroups.length > 0;
  const parentUnavailable = parentAlreadyLinked && !verifyingParent && (!parentEntry?.available || !parentSpeciesId);
  const waitingToPublish = publishing || validationLoading || healthMappingBusy || proposingSpecies;
  const publishDisabledReason = waitingToPublish
    ? t('common:disabledReasons.busy')
    : parentUnavailable
      ? t('library.publishWizard.parent.unavailable')
      : parentContextFailed
        ? t('library.publishWizard.parent.loadError')
        : verifyingParent || (loadParentPreview && !parentComparison.preview)
          ? t('library.sync.loading')
          : hasNonInlineBlockingIssues
            ? (duplicates.length === 0 && otherBlockingMessages.length === 0
              ? t('library.publishWizard.requiredFieldsBlocking', {
                fields: nonInlineMissingRequiredFields.map((item) => t(item.label_key)).join(', '),
              })
              : t('library.publishWizard.resolveBlockingIssuesTooltip'))
            : entryLookupBlocked || varietyConflictsPending
              ? t(varietyLookupFailed ? 'library.publishWizard.entryLookupFailed' : 'library.publishWizard.varieties.checking')
              : '';

  const handleConfirmLink = async () => {
    if (!crop?.id || !selectedPublicCrop || !syncPreview.preview || linkConfirmSubmittingRef.current) return;
    linkConfirmSubmittingRef.current = true;
    setLinkConfirmError('');
    setLinkConfirmSubmitting(true);
    const cropSpeciesIdForRefresh = selectedPublicCrop.crop_species ?? selectedSpecies?.id;
    try {
      const success = await onLinkPublicCrop({
        acceptedPublicLibraryTerms: false,
        cropSpeciesId: selectedPublicCrop.crop_species ?? undefined,
        originalLanguageCode,
        publicCropId: selectedPublicCrop.id,
        baseVersion: syncPreview.preview.public_version,
        cropUpdatedAt: syncPreview.preview.crop_updated_at,
        pullFields: [
          ...syncPreview.preview.changes.filter((change) => syncPreview.choices[change.field] !== 'mine' && syncPreview.choices[change.field] !== 'local').map((change) => change.field),
          ...syncPreview.roundingFields,
        ],
        pushFields: [],
        pinFields: syncPreview.selection.pinFields,
        varieties: [],
        ...(currentHealthMappings.length ? { healthMappings: currentHealthMappings } : {}),
      });
      if (!success) {
        // The candidate may have been withdrawn between preview and confirm —
        // return to the warning view with a refreshed duplicate list.
        setShowLinkConfirmation(false);
        setSelectedPublicCrop(null);
        setShowLicenseConfirmation(false);
        setShowConsentError(false);
        if (cropSpeciesIdForRefresh) {
          void runPublishPreview(cropSpeciesIdForRefresh);
        }
      }
    } finally {
      linkConfirmSubmittingRef.current = false;
      setLinkConfirmSubmitting(false);
    }
  };

  const handleConfirmSync = async () => {
    if (!crop?.id || !linkedPublicCropId || !syncPreview.preview || syncSubmittingRef.current) return;
    const sourcesInvalid = syncSelection.pushFields.length > 0 && !sourceValidation.valid;
    const needsLicense = syncSelection.pushFields.length > 0 && !termsAlreadyAccepted;
    const consentAlreadyShownAndMissing = needsLicense && showLicenseConfirmation && !acceptedLicense;
    if (sourcesInvalid || consentAlreadyShownAndMissing) {
      if (sourcesInvalid) setShowSourceErrors(true);
      if (consentAlreadyShownAndMissing) setShowConsentError(true);
      setFocusInvalidRequest((count) => count + 1);
      return;
    }
    if (needsLicense && !showLicenseConfirmation) {
      setShowLicenseConfirmation(true);
      setFocusConsentRequest((count) => count + 1);
      return;
    }
    const proposedProvenance = syncSelection.pushFields.length > 0
      ? buildContributorProposedProvenance(sourceState, syncSourceGroups)
      : undefined;
    syncSubmittingRef.current = true;
    setSyncSubmitting(true);
    setSyncError('');
    const notesLanguageCode = syncSelection.pushFields.includes('notes')
      ? (
        loadedNotesLanguageCode && loadedNotesLanguageCode !== originalLanguageCode
          ? (notesTargetLanguageChoice || defaultNotesTargetLanguage)
          : (loadedNotesLanguageCode || originalLanguageCode)
      )
      : undefined;
    try {
      const result = await onSyncPublicCrop({
        acceptedPublicLibraryTerms: needsLicense && acceptedLicense,
        publicCropId: linkedPublicCropId,
        baseVersion: syncPreview.preview.public_version,
        pullFields: syncSelection.pullFields,
        pushFields: syncSelection.pushFields,
        pinFields: syncSelection.pinFields,
        ...(currentHealthMappings.length ? { healthMappings: currentHealthMappings, cropUpdatedAt: crop.updated_at } : {}),
        ...(proposedProvenance ? { proposedProvenance } : {}),
        ...(notesLanguageCode ? { notesLanguageCode } : {}),
      });
      if (!result.success) {
        setSyncError(result.error);
        if (result.code === 'stale_public_crop_version') {
          setSyncSourceExpanded(false);
          syncPreview.reload();
        }
      }
    } finally {
      syncSubmittingRef.current = false;
      setSyncSubmitting(false);
    }
  };

  const unresolvedInlineMissingRequiredFields = inlineMissingRequiredFields.filter((item) => {
    if (item.field === 'growth_duration_days') {
      return parsedInlineFields.updates.growth_duration_days === undefined;
    }
    if (item.field === 'annual_harvest_window') {
      return parsedInlineFields.updates.annual_harvest_window === undefined;
    }
    return true;
  });

  const handlePublish = async () => {
    if (!crop?.id || publishDisabledReason || publishSubmittingRef.current) return;
    setSyncError('');
    if (selectedPublicCrop) {
      setShowLinkConfirmation(true);
      return;
    }
    const missingSpecies = !parentSpeciesId && !selectedSpecies && !isProposingNewSpecies;
    const inlineInvalid = parsedInlineFields.hasErrors || unresolvedInlineMissingRequiredFields.length > 0;
    const sourcesInvalid = showPublishSourceSection && !sourceValidation.valid;
    const consentMissing = showLicenseConfirmation && !termsAlreadyAccepted && !acceptedLicense;
    if (missingSpecies || inlineInvalid || sourcesInvalid || consentMissing) {
      if (missingSpecies) setShowSpeciesError(true);
      if (inlineInvalid) setShowInlineRequiredErrors(true);
      if (sourcesInvalid) setShowSourceErrors(true);
      if (consentMissing) setShowConsentError(true);
      setFocusInvalidRequest((count) => count + 1);
      return;
    }
    publishSubmittingRef.current = true;
    try {
      // The species proposal is submitted here rather than when the dropdown
      // entry was picked, so "Kulturart vorschlagen" is one deliberate action
      // that both files the proposal and publishes the variety under it.
      let proposedSpecies: CropSpecies | null = null;
      if (pendingSpeciesProposalName) {
        proposedSpecies = await handleProposeSpecies(pendingSpeciesProposalName);
        if (!proposedSpecies) {
          setFocusInvalidRequest((count) => count + 1);
          return;
        }
      }
      const cropSpeciesId = parentSpeciesId ?? proposedSpecies?.id ?? selectedSpecies?.id;
      if (!cropSpeciesId) {
        setShowSpeciesError(true);
        setFocusInvalidRequest((count) => count + 1);
        return;
      }
      const previewResult = await runPublishPreview(cropSpeciesId);
      if (!previewResult?.can_publish) {
        if (previewResult?.missing_required_fields.some((item) => INLINE_REQUIRED_FIELD_KEYS.has(item.field))) {
          setShowInlineRequiredErrors(true);
          setFocusInvalidRequest((count) => count + 1);
        }
        return;
      }
      const checkedParent = previewResult.variety_parent;
      const checkedEntry = checkedParent?.library_entry;
      const sameParent = !publicationParent || (
        publicationParent.id === checkedParent?.id
        && publicationParent.already_linked === checkedParent.already_linked
        && publicationParent.library_entry?.id === checkedEntry?.id
        && publicationParent.updated_at === checkedParent.updated_at
      );
      const comparison = parentComparison.preview;
      if (!sameParent || (checkedParent && checkedEntry && !checkedParent.already_linked && (
        !comparison || comparison.public_version !== checkedEntry.version || comparison.crop_updated_at !== checkedParent.updated_at
      ))) {
        setSyncError(t('library.publishWizard.parent.changed'));
        setParentContextRetry(previous => previous + 1);
        return;
      }

      if (!termsAlreadyAccepted && !showLicenseConfirmation) {
        setShowLicenseConfirmation(true);
        setFocusConsentRequest((count) => count + 1);
        return;
      }
      if (!licenseAccepted) {
        setShowConsentError(true);
        setFocusInvalidRequest((count) => count + 1);
        return;
      }

      let varietyParent: VarietyParentPublicationDecision | undefined;
      if (checkedParent) {
        varietyParent = {
          crop_id: checkedParent.id,
          public_crop_id: checkedEntry?.id ?? null,
          already_linked: checkedParent.already_linked,
          expected_updated_at: checkedParent.updated_at,
          ...(checkedEntry ? { base_version: checkedEntry.version } : {}),
          ...(checkedEntry && !checkedParent.already_linked ? {
            pull_fields: [...parentSelection.pullFields, ...parentComparison.roundingFields],
            pin_fields: parentSelection.pinFields,
          } : {}),
        };
      }
      const finalPublishSourceGroups = contributedGroupsForCrop(crop, parsedInlineFields.updates, {
        publishAsGeneral: isCropLevelPublish,
        backendGroupKeys: previewResult.contributed_provenance_groups ?? previewContributedGroups,
      });
      const proposedProvenance = buildContributorProposedProvenance(sourceState, finalPublishSourceGroups);
      await onPublish({
        acceptedPublicLibraryTerms: !termsAlreadyAccepted && acceptedLicense,
        cropSpeciesId,
        originalLanguageCode,
        varieties: selectedVarieties,
        ...(varietyParent ? { varietyParent } : {}),
        ...(currentHealthMappings.length ? { healthMappings: currentHealthMappings } : {}),
        ...(hasInlineFieldUpdates ? { fieldUpdates: parsedInlineFields.updates } : {}),
        ...(currentHealthMappings.length || hasInlineFieldUpdates ? { cropUpdatedAt: crop.updated_at } : {}),
        ...(isCropLevelPublish ? { publishAsGeneral: true } : {}),
        ...(proposedProvenance ? { proposedProvenance } : {}),
        ...(showNameHints && distinctReason.trim() ? { proposalReason: distinctReason.trim() } : {}),
        onError: (message, code) => {
          setSyncError(message);
          if (code === 'variety_parent_changed' || code === 'stale_public_crop_version') {
            setParentContextRetry(previous => previous + 1);
          } else if (code === 'duplicate_public_crop' || code === 'copublished_variety_changed') {
            setEntryLookupRetry(previous => previous + 1);
          }
        },
      });
    } finally {
      publishSubmittingRef.current = false;
    }
  };

  const handleSyncChoicesChange = (next: PublicCropSyncChoices) => {
    if (isSyncFlow && syncPreview.preview) {
      const prevPushFields = new Set(syncSelection.pushFields);
      const nextSelection = splitSyncChoices(syncPreview.preview.changes, next, {
        allowLocal: true,
        preferOwnValues: true,
      });
      const choseProposeAgain = nextSelection.pushFields.some((field) => (
        !prevPushFields.has(field)
        && syncPreview.preview?.changes.some((change) => change.field === field && change.not_accepted)
      ));
      if (choseProposeAgain) {
        setSyncSourceExpanded(true);
      } else if (nextSelection.pushFields.length === 0) {
        setSyncSourceExpanded(false);
      }
    }
    syncPreview.setChoices(next);
  };

  const syncPanel = (
    <PublicCropSyncPanel
      changes={syncPreview.preview?.changes ?? null}
      moderatorNotes={syncPreview.preview?.moderator_notes}
      choices={syncPreview.choices}
      onChoicesChange={handleSyncChoicesChange}
      cropValues={{ ...crop, cultivation_types: cropGrowthDurationTypes(crop) }}
      requiresModeration={Boolean(syncPreview.preview?.requires_moderation)}
      loadError={syncPreview.loadError}
      disabled={linkConfirmSubmitting || syncSubmitting || publishing}
      allowLocal
      keepMineLocally={!isSyncFlow}
      preferOwnValues={isSyncFlow}
      notesLanguageCode={syncPreview.preview?.notes_language_code}
      targetNotesLanguageCode={notesTargetLanguageChoice ?? defaultNotesTargetLanguage}
      onTargetNotesLanguageCodeChange={setNotesTargetLanguageChoice}
    />
  );

  const varietySelectionBox = showVarietySelection ? (
    <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 2, py: 1.5 }}>
      <Typography variant="subtitle2">
        {t('library.publishWizard.varieties.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('library.publishWizard.varieties.description')}
      </Typography>
      {varietyConflictsPending ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
          <CircularProgress color="inherit" size={14} />
          <Typography variant="caption" color="text.secondary">
            {t('library.publishWizard.varieties.checking')}
          </Typography>
        </Stack>
      ) : null}
      <FormGroup sx={{ mt: 0.5 }}>
        {varietyCandidates.map((candidate) => (
          <FormControlLabel
            key={candidate.cropId}
            control={(
              <Checkbox
                size="small"
                checked={!deselectedVarietyIds.has(candidate.cropId)}
                onChange={() => toggleVariety(candidate.cropId)}
              />
            )}
            // The hint sits inside the label so it stays with its own Sorte
            // when it wraps to a second line on narrow screens, and so the
            // checkbox announces it too.
            label={(
              <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span>{candidate.label}</span>
                {candidate.existingPublicCrop ? (
                  <Typography variant="caption" color="text.secondary">
                    {t('library.publishWizard.varieties.alreadyPublic')}
                  </Typography>
                ) : null}
              </Stack>
            )}
          />
        ))}
      </FormGroup>
    </Box>
  ) : null;

  const consentError = showConsentError && showLicenseConfirmation && !termsAlreadyAccepted && !acceptedLicense
    ? t('library.publishConfirm.acceptLicenseRequired')
    : null;
  const licenseBox = showLicenseConfirmation && !termsAlreadyAccepted ? (
    <PublicLibraryTermsConsent
      checked={acceptedLicense}
      onChange={(checked) => {
        setAcceptedLicense(checked);
        if (checked) setShowConsentError(false);
      }}
      error={consentError}
      inputRef={licenseCheckboxRef}
      containerRef={licenseContainerRef}
      disabled={publishing || syncSubmitting || healthMappingBusy}
    />
  ) : null;

  const healthMappingCrops = crop ? [crop, ...varieties.filter(variety => selectedVarieties.some(item => item.cropId === variety.id)
    && !(variety.plant_health == null && variety.general_crop === crop.id))] : [];
  const hasOpenHealthMappings = healthMappingCrops.some(item => (
    (item.plant_health ?? item.effective_values?.plant_health)?.entries.some(entry => !entry.catalogue_identity)
  ));
  const healthMappingPanel = open && crop ? <>
    {healthMappingCrops.map(item => (
      <PlantHealthPublicationPanel key={item.id} crop={item}
        inheritedSource={projectCrops.find(source => source.id === item.general_crop)}
        onNavigate={onClose}
        disabled={healthMappingBusy || publishing || syncSubmitting || linkConfirmSubmitting}
        onBusyChange={setHealthMappingBusy}
        drafts={healthMappings} onChange={updateHealthMapping} />
    ))}
  </> : null;
  const publicationTitle = isCropLevelPublish
    ? t('library.publishWizard.title')
    : t('library.publishWizard.varietyTitle', { variety: crop?.variety?.trim() });
  // `requires_moderation`: not every value would publish directly (#2419);
  // `reviews_everything`: none would, e.g. for a restricted account or an API token.
  const publishPreview = currentParentContext?.preview ?? validationResult;
  const requiresReview = publishPreview?.requires_moderation;
  const reviewsEverything = contributorTrustEnabled
    ? publishPreview?.contribution_policy?.reviews_everything ?? requiresReview
    : requiresReview;
  const handleLinkFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handleConfirmLink();
  };
  const handleSyncFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handleConfirmSync();
  };
  const handlePublishFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handlePublish();
  };

  if (showLinkConfirmation && selectedPublicCrop) {
    return (
      <Dialog {...dialogProps} onClose={linkConfirmSubmitting || publishing || healthMappingBusy ? undefined : onClose}>
        <Box
          component="form"
          ref={formRef}
          noValidate
          onSubmit={handleLinkFormSubmit}
          sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
        >
          <DialogTitle>{t('library.linkExisting.title')}</DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2.25} sx={{ pt: 0.5 }}>
              <Box>
                <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                  {t('library.publishWizard.linkConfirm.heading')}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                  {t('library.publishWizard.linkConfirm.description', {
                    local: crop ? formatCropDisplayName(crop) : '',
                    public: getPublicCropOptionLabel(selectedPublicCrop),
                  })}
                </Typography>
              </Box>

              {healthMappingPanel}
              {syncPanel}

              <Alert severity="info">{t('library.linkExisting.inheritance')}</Alert>


              {linkConfirmError ? <Alert severity="error">{linkConfirmError}</Alert> : null}

            </Stack>
          </DialogContent>
          <DialogActions sx={{ px: 3, py: 2, flexWrap: 'wrap', gap: 1 }}>
            <Button type="button" onClick={handleCancelLinkConfirmation} variant="outlined" disabled={linkConfirmSubmitting || publishing || healthMappingBusy}>
              {t('library.publishWizard.linkConfirm.back')}
            </Button>
            <Button type="button" onClick={onClose} variant="outlined" disabled={linkConfirmSubmitting || publishing || healthMappingBusy}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={
                linkConfirmSubmitting
                || healthMappingBusy
                || publishing
                || !syncPreviewLoaded
              }
            >
              {linkConfirmSubmitting || publishing
                ? t('library.publishing')
                : t('library.linkExisting.confirm')}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
    );
  }

  if (isSyncFlow) {
    const hasNoDifferences = syncPreview.preview !== null && syncPreview.preview.changes.length === 0;
    const syncDisabledReason = syncSubmitting || healthMappingBusy || publishing
      ? t('common:disabledReasons.busy')
      : hasNoDifferences && !currentHealthMappings.length
        ? t('library.sync.noChanges')
        : !syncPreviewLoaded
          ? t('library.sync.loading')
          : '';
    const syncTitle = opening.kind === 'pushUpdate' || opening.kind === 'updateProposal'
      ? t(`library.libraryAction.${opening.kind}`)
      : t('library.sync.dialogTitle');
    const contributeLabel = t('library.publishWizard.contribute');
    const applyLabel = t('library.publicUpdate.apply');
    const sharesValues = syncSelection.pushFields.length > 0;
    const idleSubmitLabel = sharesValues ? contributeLabel : applyLabel;
    const submittingLabel = sharesValues ? t('library.publishing') : t('library.publicUpdate.applying');
    return (
      <Dialog {...dialogProps} onClose={publishing || syncSubmitting || healthMappingBusy ? undefined : onClose}>
        <Box
          component="form"
          ref={formRef}
          noValidate
          onSubmit={handleSyncFormSubmit}
          sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
        >
          <DialogTitle>{syncTitle}</DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2.25} sx={{ pt: 0.5 }}>
              <Typography variant="body2" color="text.secondary" sx={wholeWordWrapSx}>
                {t('library.sync.intro', {
                  name: selectedPublicCrop ? getPublicCropOptionLabel(selectedPublicCrop) : publicCropInput,
                })}
              </Typography>
              {crop?.public_change_proposal_pending ? (
                <Alert severity="info">
                  {t('library.sync.updatingPendingProposal')}
                </Alert>
              ) : null}

              {syncError ? <Alert severity="error">{syncError}</Alert> : null}
              {healthMappingPanel}
              {syncPanel}
              {syncSelection.pushFields.length > 0 ? (
                <ContributorSourceSection
                  value={sourceState}
                  onChange={setSourceState}
                  groups={syncSourceGroups}
                  growthDurationTypes={cropGrowthDurationTypes(crop)}
                  validation={sourceValidation}
                  showErrors={showSourceErrors}
                  disabled={publishing || syncSubmitting || healthMappingBusy}
                  expanded={syncSourceExpanded}
                  onExpandedChange={setSyncSourceExpanded}
                />
              ) : null}

              {licenseBox}
            </Stack>
          </DialogContent>
          <DialogActions sx={{ px: 3, py: 2, flexWrap: 'wrap', gap: 1 }}>
            <Button type="button" onClick={onClose} variant="outlined" disabled={publishing || syncSubmitting || healthMappingBusy}>{t('common:actions.cancel')}</Button>
            <DisabledActionTooltip title={syncDisabledReason}>
              <Button
                type="submit"
                variant="contained"
                disabled={Boolean(syncDisabledReason)}
              >
                <ReservedWidthLabel
                  label={syncSubmitting ? submittingLabel : idleSubmitLabel}
                  reserve={[contributeLabel, applyLabel]}
                />
              </Button>
            </DisabledActionTooltip>
          </DialogActions>
        </Box>
      </Dialog>
    );
  }

  if (checkingAutomaticLink) {
    return (
      <Dialog {...dialogProps} onClose={onClose}>
        <DialogTitle>{publicationTitle}</DialogTitle>
        <DialogContent dividers>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }} role="status">
            <CircularProgress size={24} />
            <Typography>{t('common:messages.loading')}</Typography>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button type="button" onClick={onClose} variant="outlined">{t('common:actions.cancel')}</Button>
        </DialogActions>
      </Dialog>
    );
  }

  const pendingDraftProposal = validationResult?.pending_draft_proposal ?? null;
  const pendingDuplicates = validationResult?.pending_duplicates ?? [];
  const speciesErrorText = proposeSpeciesError
    || (showSpeciesError && !parentSpeciesId && !selectedSpecies && !isProposingNewSpecies
      ? t('library.publishWizard.blockingReasons.missingCropSpecies')
      : '');

  return (
    <Dialog {...dialogProps} onClose={publishing || syncSubmitting || healthMappingBusy ? undefined : onClose}>
      <Box
        component="form"
        ref={formRef}
        noValidate
        onSubmit={handlePublishFormSubmit}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle>{publicationTitle}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2.25} sx={{ pt: 0.5 }}>
          {(!publicationParent || !parentAlreadyLinked) && (
            <Typography variant="body2" color="text.secondary">
              {publicationParent
                ? t('library.publishWizard.parent.chooseSpecies')
                : t('library.publishWizard.intro', { name: crop ? formatCropDisplayName(crop) : '' })}
            </Typography>
          )}

          {syncError ? <Alert severity="error">{syncError}</Alert> : null}
          {pendingDraftProposal ? (
            <Alert severity="info">
              {t('library.publishWizard.pendingDraftNotice', {
                revision: pendingDraftProposal.revision,
              })}
            </Alert>
          ) : null}
          {pendingDuplicates.length > 0 ? (
            <Alert severity="info">
              {t('library.publishWizard.pendingDuplicatesNotice', {
                count: pendingDuplicates.length,
              })}
            </Alert>
          ) : null}
          {parentContextFailed ? <Alert severity="error" action={
            <Button color="inherit" onClick={() => setParentContextRetry(previous => previous + 1)}>
              {t('common:runtime.retryAction')}
            </Button>
          }>{t('library.publishWizard.parent.loadError')}</Alert> : null}
          {parentUnavailable ? <Alert severity="error">{t('library.publishWizard.parent.unavailable')}</Alert> : null}
          {requiresReview ? <Typography variant="body2" color="text.secondary">
            {t(reviewsEverything ? 'library.publishWizard.reviewNotice' : 'library.publishWizard.reviewNoticeMixed')}
          </Typography> : null}
          {healthMappingPanel}
          <Stack spacing={2}>
            {parentAlreadyLinked ? (parentEntry?.available && (
              <Box>
                <Typography variant="body2">{t('library.publishWizard.parent.linkedIntro')}</Typography>
                <Typography variant="subtitle2" sx={{ mt: 1 }}>
                  {t('library.publishWizard.parent.linkedSpecies', { name: parentEntry.display_name || parentEntry.name })}
                </Typography>
                <Typography variant="body2" color="text.secondary">{t('library.publishWizard.parent.linkedHint')}</Typography>
              </Box>
            )) : <CropSpeciesPicker
              species={species}
              loading={speciesLoading}
              value={selectedSpecies}
              onChange={handleSpeciesChange}
              inputValue={speciesInputValue}
              onInputValueChange={handleSpeciesInputChange}
              proposalName={pendingSpeciesProposalName}
              onProposalNameChange={handleSpeciesProposalNameChange}
              proposing={proposingSpecies}
              localCropName={crop?.name}
              errorText={speciesErrorText}
              inputRef={speciesInputRef}
              allowProposal={!matchedSpeciesGroup}
              required
              serverSearched
              autoFocus={!hasOpenHealthMappings && !selectedSpecies && !automaticSpecies}
            />}
            {!parentAlreadyLinked && matchedSpeciesGroup ? (
              <Alert severity="info" data-testid="publish-species-group-notice">
                {t('library.publishWizard.speciesGroupNotice', {
                  name: matchedSpeciesGroup.display_name || matchedSpeciesGroup.name,
                })}
              </Alert>
            ) : null}

            {duplicates.length ? (
              <Alert severity="warning">
                <Typography variant="body2">
                  {t('library.publishWizard.duplicateBlockingIntro')}
                </Typography>
                <Typography variant="body2" sx={{ mb: 0.5 }}>
                  {t('library.publishWizard.duplicateBlockingLinkHint')}
                </Typography>
                <Stack component="ul" sx={{ m: 0, pl: 2.5 }} spacing={0.5}>
                  {duplicates.map((item) => (
                    <Stack component="li" key={item.id} spacing={0.25} sx={{ display: 'list-item' }}>
                      <Typography variant="body2">
                        {formatCropDisplayName({
                          crop_display_name: item.display_name,
                          name: item.name,
                          variety: item.variety,
                        })}
                      </Typography>
                      <Stack direction="row" useFlexGap spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                        <Link component={RouterLink} to={`/app/crop-library?cropId=${item.id}`} target="_blank" rel="noopener">
                          {t('library.publishWizard.duplicateViewLink')}
                        </Link>
                        <Button
                          size="small"
                          sx={{ textAlign: 'left', justifyContent: 'flex-start', minWidth: 0, px: { xs: 0, sm: 3 } }}
                          onClick={() => void handleLinkDuplicate(item)}
                          disabled={linkConfirmLoadingId !== null}
                        >
                          {linkConfirmLoadingId === item.id
                            ? t('library.publishing')
                            : t('library.publishWizard.duplicateLinkAction')}
                        </Button>
                      </Stack>
                    </Stack>
                  ))}
                </Stack>
              </Alert>
            ) : null}
            {linkConfirmError ? <Alert severity="error">{linkConfirmError}</Alert> : null}
            {showNameHints ? (
              <Alert severity="info" data-testid="publish-name-hints">
                <Stack spacing={1}>
                  {nameSuggestions.length > 0 ? (
                    <Typography variant="body2">{t('library.nameHints.intro')}</Typography>
                  ) : null}
                  <PublicCropNameHintList
                    suggestions={nameSuggestions}
                    typeNameMatch={typeNameMatch}
                    speciesName={typeNameSpeciesName}
                    renderActions={(item) => (
                      <Stack direction="row" useFlexGap spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                        <Link component={RouterLink} to={`/app/crop-library?cropId=${item.id}`} target="_blank" rel="noopener">
                          {t('library.publishWizard.duplicateViewLink')}
                        </Link>
                        <Button
                          size="small"
                          sx={{ textAlign: 'left', justifyContent: 'flex-start', minWidth: 0, px: { xs: 0, sm: 3 } }}
                          onClick={() => void handleLinkDuplicate(item)}
                          disabled={linkConfirmLoadingId !== null || publishing}
                        >
                          {linkConfirmLoadingId === item.id
                            ? t('library.publishing')
                            : t('library.publishWizard.duplicateLinkAction')}
                        </Button>
                      </Stack>
                    )}
                  />
                  <TextField
                    size="small"
                    fullWidth
                    label={t('library.nameHints.reasonLabel')}
                    helperText={t('library.nameHints.reasonHelper')}
                    value={distinctReason}
                    onChange={(event) => setDistinctReason(event.target.value)}
                    disabled={publishing}
                    slotProps={{ htmlInput: { maxLength: DISTINCT_REASON_MAX_LENGTH } }}
                  />
                </Stack>
              </Alert>
            ) : null}


            {publicationParent && !parentAlreadyLinked && (selectedSpecies || isProposingNewSpecies) && (
              <Typography variant="body2" color="text.secondary">
                {t(parentEntry ? 'library.publishWizard.parent.linkExisting' : 'library.publishWizard.parent.create',
                  { name: publicationParent.display_name || publicationParent.name })}
              </Typography>
            )}
            {loadParentPreview && parentComparison.loadError ? (
              <Alert severity="error" action={
                <Button color="inherit" onClick={parentComparison.reload}>{t('common:runtime.retryAction')}</Button>
              }>{parentComparison.loadError}</Alert>
            ) : null}

            {varietySelectionBox}

            {selectedSpecies && varietyLookupFailed ? (
              <Alert severity="error" action={
                <Button color="inherit" onClick={() => setEntryLookupRetry((value) => value + 1)}>
                  {t('common:runtime.retryAction')}
                </Button>
              }>{t('library.publishWizard.entryLookupFailed')}</Alert>
            ) : null}
          </Stack>

          {shouldShowProposedSpeciesNotice ? (
            <Alert severity="success" onClose={() => setProposedSpeciesName(null)}>
              {t('library.publishWizard.proposedSpeciesNotice', { name: proposedSpeciesName })}
            </Alert>
          ) : null}

          {validationResult?.general_crop_notice && !publicationParent && !generalNoticeDismissed ? (
            <Alert severity="info" onClose={() => setGeneralNoticeDismissed(true)}>
              {t(
                validationResult.general_crop_notice.is_stale
                  ? 'library.publishWizard.generalCropNoticeStale'
                  : 'library.publishWizard.generalCropNoticeIncomplete',
                { name: selectedSpecies ? getCropSpeciesDisplayName(selectedSpecies, originalLanguageCode) : '' },
              )}
              {' '}
              <Link
                component={RouterLink}
                to={`/app/crop-library?cropId=${validationResult.general_crop_notice.public_crop_id}`}
                target="_blank"
                rel="noopener"
              >
                {t('library.publishWizard.generalCropNoticeLink')}
              </Link>
            </Alert>
          ) : null}

          {validationResult?.unpublishable_companion_count ? (
            <Alert severity="info" data-testid="publish-unpublishable-companions">
              {t('companions.publishSkipped', { count: validationResult.unpublishable_companion_count })}
            </Alert>
          ) : null}
          {validationResult?.unpublishable_plant_health_count ? <Alert severity="info">
            {t('plantHealth.publishSkipped', { number: validationResult.unpublishable_plant_health_count })}
          </Alert> : null}

          {otherBlockingMessages.map((message) => (
            <Alert key={message} severity="warning">{message}</Alert>
          ))}

          {hasVisibleValidationIssues ? (
            <Stack spacing={1.5}>
              <PublishTimingGapsPanel
                requiredFields={displayedRequiredFields}
                stillMissingRequiredFields={missingRequiredFields}
                drafts={inlineFieldDrafts}
                errors={parsedInlineFields.errors}
                showRequiredErrors={showInlineRequiredErrors}
                disabled={publishing || proposingSpecies || syncSubmitting || linkConfirmSubmitting}
                language={originalLanguageCode}
                t={t}
                onChange={handleInlineFieldChange}
              />
            </Stack>
          ) : null}

          {showPublishSourceSection ? (
            <ContributorSourceSection
              value={sourceState}
              onChange={setSourceState}
              groups={publishSourceGroups}
              growthDurationTypes={cropGrowthDurationTypes(crop)}
              validation={sourceValidation}
              showErrors={showSourceErrors}
              disabled={publishing || proposingSpecies || syncSubmitting || linkConfirmSubmitting}
            />
          ) : null}

          {licenseBox}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2, flexWrap: 'wrap', gap: 1 }}>
        {/* Explains, right where the decision is made, that pressing the button
            files a proposal *and* publishes the variety provisionally. */}
        {isProposingNewSpecies ? (
          <Typography variant="body2" color="text.secondary" sx={{ flexBasis: '100%', mb: 0.5 }}>
            {t('library.publishWizard.proposeSpeciesPublishHint', { name: pendingSpeciesProposalName })}
          </Typography>
        ) : null}
        <Button type="button" onClick={onClose} variant="outlined" disabled={publishing || syncSubmitting || healthMappingBusy}>{t('common:actions.cancel')}</Button>
        <DisabledActionTooltip title={publishDisabledReason}>
          <Button
            type="submit"
            variant="contained"
            disabled={Boolean(publishDisabledReason)}
          >
            {publishing || validationLoading || proposingSpecies
              ? t('library.publishing')
              : hasNonInlineBlockingIssues && (duplicates.length > 0 || otherBlockingMessages.length > 0)
                ? t('library.publishWizard.resolveBlockingIssues')
                : isProposingNewSpecies
                    ? t('library.publishWizard.proposeSpeciesSubmit')
                    : selectedPublicCrop
                      ? t('library.publishWizard.continueToComparison')
                      : t(reviewsEverything
                        ? 'library.publishWizard.submitForReview'
                        : requiresReview ? 'library.publishWizard.contribute' : 'library.publishWizard.publishNow')}
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
      </Box>
    </Dialog>
  );
}

