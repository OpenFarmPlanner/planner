import type { StagedPlantHealthMapping } from '../api/types';
import { PublicCropVarietyImportDialog } from '../crop-library/components/PublicCropVarietyImportDialog';
import type { PublicCropSyncSubmitResult } from '../crops/publicCropSync';
import { ExistingCropLinkDialog } from '../crops/ExistingCropLinkDialog';
/**
 * Crops (Kulturen) page component.
 * 
 * Displays crop crop details with searchable dropdown.
 * Includes create and edit functionality for crops.
 * UI text is in German, code comments remain in English.
 * 
 * @returns The Crops page component
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router';
import { useTranslation } from '../i18n';
import { FALLBACK_LANGUAGE, normalizeLanguageTag } from '../i18n/languages';
import PageContainer from '../components/layout/PageContainer';
import { bedAPI, cropAPI, fieldAPI, type Crop } from '../api/api';
import type {
  CropBulkDeleteResult,
  CropBulkLibraryUpdateResult,
  CropColorResetEntry,
  CropHistoryEntry,
  CropSpeciesReviewResult,
} from '../api/types';
import { CropDetail } from '../crops/CropDetail';
import { CropBulkDeletionDialog } from '../crops/CropBulkDeletionDialog';
import { CropBulkLibraryUpdateDialog } from '../crops/CropBulkLibraryUpdateDialog';
import CropSpeciesReviewDialog from '../crops/speciesReview/CropSpeciesReviewDialog';
import { SPECIES_REVIEW_PARAM } from '../crops/speciesReview/speciesReviewModel';
import { useProjectCropSelection } from '../crops/useProjectCropSelection';
import { CropForm, type FirstVarietyDraft } from '../crops/CropForm';
import { PublicCropLibraryDialog } from '../crop-library/components/PublicCropLibraryDialog';
import {
  Alert,
  Box,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useCommandContextTag, useRegisterCommands, useRegisterCreateActions } from '../commands/useCommandContext';
import {
  type SnackbarState,
} from './cropsPageUtils';
import { createCropsCommandSpecs } from './cropsCommandSpecs';
import {
  buildCropSavePayload,
  buildGeneralCropDraftForFirstVariety,
  omitInheritedLibraryValues,
} from './cropsSaveUtils';
import { getCropHistoryRestoreError, type HistoryScope } from './cropsHistoryUtils';
import { useSelectedCropSync } from './useSelectedCropSync';
import { useAuth } from '../auth/useAuth';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import { usePublicCropLibrary } from './usePublicCropLibrary';
import { getDeleteDialogCropName, useCropDelete } from './useCropDelete';
import { useCropImportExport } from './useCropImportExport';
import { CropsImportDialog } from './CropsImportDialog';
import { CropsImportStartDialog } from './CropsImportStartDialog';
import { CropsExportDialog } from './CropsExportDialog';
import { CropsPublishingWizardDialog } from './CropsPublishingWizardDialog';
import { UnlinkPublicCropDialog } from '../crops/UnlinkPublicCropDialog';
import { RepublishPublicCropDialog } from '../crops/RepublishPublicCropDialog';
import { CropsHistoryDialog } from './CropsHistoryDialog';
import { AlertSnackbar } from '../components/feedback/AlertSnackbar';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { SpeciesReviewUndoConfirmDialog } from '../crops/speciesReview/SpeciesReviewUndoConfirmDialog';
import { useSpeciesReviewUndo } from '../crops/speciesReview/useSpeciesReviewUndo';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import { getFirstMissingCultivationPlanRequirement } from './requirementFlow';
import type { RootLayoutOutletContext, TopbarContextAction } from '../navigation/topbarTypes';
import { useTopbarContextActions } from '../hooks/useTopbarContextActions';
import {
  DeleteUndoSnackbar,
} from '../components/data-grid';
import { getCropGroupKey, indexCropsById } from '../crops/cropHierarchy';
import type { PublishVarietySelection } from '../crops/publishVarieties';
import { buildVarietyInheritanceBaseline, buildVarietyTimingWindowBaseline } from '../crops/varietyValueSource';
import { normalizeCropIdentityValue } from '../crops/cropIdentity';
import { CropCompanionEditor } from '../crops/CropCompanionEditor';
import LoadRetryButton from '../components/LoadRetryButton';
import { useMeasurements } from '../hooks/useMeasurements';

// Stable identity so the memos downstream do not see a new array on every
// render while no project is selected.
const EMPTY_CROPS: Crop[] = [];

function Crops() {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const location = useLocation();
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const setTopbarContextActions = outletContext?.setTopbarContextActions;
  const activeSeasonLoaded = outletContext?.activeSeasonLoaded ?? true;
  const isMissingActiveSeason = Boolean(outletContext) && activeSeasonLoaded && !outletContext?.activeSeason;
  const { shouldShowProjectRequiredState, missingProjectReason, activeProjectId, activeProjectMembership } = useProjectRequirement();
  const [bulkUndo, setBulkUndo] = useState<{ projectId: number; result: CropBulkDeleteResult } | null>(null);
  const recoveringBulk = useRef(false);
  const [colorResetTarget, setColorResetTarget] = useState<{
    projectId: number; varieties: CropColorResetEntry[];
  } | null>(null);
  const [colorResetUndo, setColorResetUndo] = useState<{ projectId: number; token: string; count: number } | null>(null);
  const [speciesReviewProjectId, setSpeciesReviewProjectId] = useState<number | null>(null);
  const [savingColorReset, setSavingColorReset] = useState(false);
  const { selectedCropId, updateSelectedCropId } = useSelectedCropSync();

  const [loadedCrops, setCrops] = useState<Crop[]>([]);
  const [isFetchingCrops, setIsCropsLoading] = useState(true);
  // Whether a crop list response has already been rendered. Guards the loading
  // state in fetchCrops below so later refetches keep the list on screen.
  const hasLoadedCropsRef = useRef(false);
  const [initialLoadFailed, setInitialLoadFailed] = useState(false);
  const [demandFocus, setDemandFocus] = useState<string>();
  const [showForm, setShowForm] = useState(false);
  const [companionOwner, setCompanionOwner] = useState<Crop | null>(null);
  const [editingCrop, setEditingCrop] = useState<Crop | undefined>(undefined);
  const [cropFormKind, setCropFormKind] = useState<'crop' | 'variety'>('crop');
  const [initialFormDraft, setInitialFormDraft] = useState<Partial<Crop> | undefined>(undefined);
  const [snackbar, setSnackbar] = useState<SnackbarState>({ open: false, message: '', severity: 'success' });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRestoreError, setHistoryRestoreError] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<CropHistoryEntry[]>([]);
  const [historyScope, setHistoryScope] = useState<HistoryScope>('crop');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearch = useCallback(() => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, []);
  const [hasFieldsLoaded, setHasFields] = useState(false);
  const [hasBedsLoaded, setHasBeds] = useState(false);

  // Without a project nothing is fetched, so the page reports an empty,
  // settled state. Derived during render rather than pushed into state from
  // the load effect below — that reset is what react-hooks/set-state-in-effect
  // flags, and deriving also avoids the extra render pass it caused.
  const crops = shouldShowProjectRequiredState ? EMPTY_CROPS : loadedCrops;
  const exportViewRef = useRef<((records: Crop[]) => Crop[]) | null>(null);
  const bulkSelection = useProjectCropSelection(activeProjectId, crops);
  const bulkTarget = bulkSelection.target;
  const bulkLibraryUpdateTarget = bulkSelection.libraryUpdateTarget;
  const isCropsLoading = shouldShowProjectRequiredState ? false : isFetchingCrops;
  const hasFields = shouldShowProjectRequiredState ? false : hasFieldsLoaded;
  const hasBeds = shouldShowProjectRequiredState ? false : hasBedsLoaded;

  const routeParams = new URLSearchParams(location.search);
  const selectedCrop = crops.find((crop) => crop.id === selectedCropId);

  const showSnackbar = useCallback((message: string, severity: 'success' | 'error' | 'info') => {
    setSnackbar({ open: true, message, severity });
  }, []);

  const replaceSavedCrop = useCallback((savedCrop: Crop): void => {
    setCrops((currentCrops) => {
      const savedCropId = savedCrop.id;
      if (savedCropId === undefined) {
        return currentCrops;
      }

      const cropExists = currentCrops.some((crop) => crop.id === savedCropId);
      if (!cropExists) {
        return [...currentCrops, savedCrop];
      }

      return currentCrops.map((crop) => (
        crop.id === savedCropId ? savedCrop : crop
      ));
    });
  }, []);

  const loadCrops = useCallback(async (preservedCrop?: Crop, importProjectId?: number) => {
    const inRequestedProject = () => importProjectId === undefined
      || Number(window.localStorage.getItem('activeProjectId')) === importProjectId;
    if (!inRequestedProject()) return false;
    // Only the first load swaps the page for the loading card. A refetch that
    // runs while crops are already on screen (save, import, publish to the
    // public library) would otherwise unmount the detail area including the
    // crop list, which drops the list's scroll position back to the top.
    const isInitialLoad = !hasLoadedCropsRef.current;
    if (isInitialLoad) {
      setIsCropsLoading(true);
      setInitialLoadFailed(false);
    }
    try {
      const { results: fetchedCrops } = await cropAPI.listAll();
      if (!inRequestedProject()) return false;
      hasLoadedCropsRef.current = true;
      if (!preservedCrop?.id) {
        setCrops(fetchedCrops);
        return true;
      }

      const preservedCropId = preservedCrop.id;
      const fetchedCropIds = new Set(fetchedCrops.map((crop) => crop.id));
      const nextCrops = fetchedCrops.map((crop) => (
        crop.id === preservedCropId
          ? { ...crop, ...preservedCrop }
          : crop
      ));
      setCrops(
        fetchedCropIds.has(preservedCropId)
          ? nextCrops
          : [...nextCrops, preservedCrop],
      );
      return true;
    } catch (error) {
      console.error('Error fetching crops:', error);
      if (isInitialLoad) {
        setInitialLoadFailed(true);
      } else if (importProjectId === undefined) {
        showSnackbar(t('messages.fetchError'), 'error');
      }
      return false;
    } finally {
      if (isInitialLoad) {
        setIsCropsLoading(false);
      }
    }
  }, [showSnackbar, t]);

  const fetchCrops = useCallback(async (preservedCrop?: Crop) => {
    await loadCrops(preservedCrop);
  }, [loadCrops]);

  const {
    deleteDialogCrop,
    deleteDialogImpact,
    setDeleteDialogCrop,
    setDeleteDialogImpact,
    pendingCropDeletions,
    handleDelete,
    handleDeleteConfirm,
    undoPendingCropDeletion,
    closePendingCropDeletionSnackbar,
  } = useCropDelete({
    crops,
    setCrops,
    selectedCropId,
    updateSelectedCropId,
    showSnackbar,
    reloadCrops: loadCrops,
  });

  const deleteDialogMessage = useMemo(() => {
    if (!deleteDialogCrop) {
      return '';
    }
    const cropName = getDeleteDialogCropName(deleteDialogCrop, crops);
    if (!deleteDialogImpact) {
      return t('deleteDialog.confirmation', { name: cropName });
    }

    const keptVarietyCount = deleteDialogImpact.kept_variety_count ?? 0;
    const varietyCount = deleteDialogImpact.variety_count;
    if (keptVarietyCount === 0 && varietyCount === 0) {
      return t('deleteDialog.confirmation', { name: cropName });
    }

    const varietyNames = deleteDialogImpact.varieties.map((variety) => variety.name).join(', ');
    let baseMessage: string;
    if (keptVarietyCount > 0) {
      baseMessage = t('deleteDialog.surplusGeneralConfirmation', { name: cropName, count: keptVarietyCount });
    } else if (deleteDialogImpact.group_without_general) {
      baseMessage = t('deleteDialog.groupOnlyConfirmation', { count: varietyCount, varieties: varietyNames });
    } else {
      baseMessage = t('deleteDialog.cascadeConfirmation', {
        name: cropName,
        count: varietyCount,
        varieties: varietyNames,
      });
    }
    const notes = [
      deleteDialogImpact.inheritance_source && deleteDialogImpact.inherited_values_change
        ? t('deleteDialog.inheritedValuesChange', {
          name: deleteDialogImpact.inheritance_source.name,
          count: keptVarietyCount,
        })
        : null,
      deleteDialogImpact.planning_data_count > 0
        ? t('deleteDialog.planningDataWarning', { count: deleteDialogImpact.planning_data_count })
        : null,
    ].filter((note): note is string => Boolean(note));

    return (
      <>
        <Box component="span" sx={{ display: 'block' }}>{baseMessage}</Box>
        {notes.map((note) => (
          <Box key={note} component="span" sx={{ display: 'block', mt: 1 }}>{note}</Box>
        ))}
      </>
    );
  }, [crops, deleteDialogCrop, deleteDialogImpact, t]);

  const completeBulkDeletion = (projectId: number, result: CropBulkDeleteResult) => {
    if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
    bulkSelection.completeTarget();
    setBulkUndo({ projectId, result });
    void loadCrops(undefined, projectId);
  };

  const completeBulkLibraryUpdate = (projectId: number, result: CropBulkLibraryUpdateResult) => {
    if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
    bulkSelection.completeLibraryUpdateTarget();
    void loadCrops(undefined, projectId);
    const completed = result.updated_count > 0
      ? t('library.bulkUpdate.completed', { count: result.updated_count })
      : t('library.bulkUpdate.completedNoChanges');
    const kept = result.kept_local_conflicts > 0
      ? ` ${t('library.bulkUpdate.resultKept', { count: result.kept_local_conflicts })}.`
      : '';
    showSnackbar(
      `${completed}${kept}`,
      result.updated_count > 0 ? 'success' : 'info',
    );
  };

  const resetSelectedColors = async () => {
    if (!colorResetTarget || colorResetTarget.projectId !== activeProjectId || savingColorReset) return;
    const { projectId, varieties } = colorResetTarget;
    setSavingColorReset(true);
    try {
      const { data } = await cropAPI.resetVarietyColors(projectId, varieties);
      if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
      setColorResetTarget(null);
      bulkSelection.cancel();
      setColorResetUndo(data.undo_token ? { projectId, token: data.undo_token, count: data.updated_count } : null);
      await loadCrops(undefined, projectId);
    } catch {
      if (Number(window.localStorage.getItem('activeProjectId')) === projectId) {
        setColorResetTarget(null);
        showSnackbar(t('colorReset.failed'), 'error');
        await loadCrops(undefined, projectId);
      }
    } finally {
      setSavingColorReset(false);
    }
  };

  const undoSelectedColorReset = async () => {
    if (!colorResetUndo || colorResetUndo.projectId !== activeProjectId || savingColorReset) return;
    const { projectId, token } = colorResetUndo;
    setSavingColorReset(true);
    try {
      const { data } = await cropAPI.undoVarietyColorReset(projectId, token);
      if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
      setColorResetUndo(null);
      if (await loadCrops(undefined, projectId)) {
        showSnackbar(t('colorReset.restored', { count: data.updated_count }), 'success');
      }
    } catch {
      if (Number(window.localStorage.getItem('activeProjectId')) === projectId) {
        showSnackbar(t('colorReset.undoFailed'), 'error');
      }
    } finally {
      setSavingColorReset(false);
    }
  };

  const {
    speciesReviewUndo, setSpeciesReviewUndo, undoSpeciesReview,
    confirmation: speciesReviewUndoConfirmation, busy: speciesReviewUndoBusy, confirmUndo: confirmSpeciesReviewUndo,
    cancelConfirmation: cancelSpeciesReviewUndoConfirmation,
  } = useSpeciesReviewUndo({ activeProjectId, loadCrops, showSnackbar });

  const completeSpeciesReview = (projectId: number, result: CropSpeciesReviewResult) => {
    setSpeciesReviewProjectId(null);
    if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
    const count = result.applied_count + result.kept_count;
    if (result.batch_id != null) {
      setSpeciesReviewUndo({ projectId, batchId: result.batch_id, count });
    } else {
      showSnackbar(t('speciesReview.applied', { count }), 'success');
    }
    void loadCrops(undefined, projectId);
  };

  const recoverBulkDeletion = async () => {
    if (!bulkUndo || bulkUndo.projectId !== activeProjectId || recoveringBulk.current) return;
    const { projectId, result } = bulkUndo;
    recoveringBulk.current = true;
    try {
      const { data } = await cropAPI.recoverBulkDelete(projectId, result.batch_id);
      if (Number(window.localStorage.getItem('activeProjectId')) !== projectId) return;
      setBulkUndo(current => current?.result.batch_id === result.batch_id ? null : current);
      if (await loadCrops(undefined, projectId)) {
        showSnackbar(t('bulkDelete.recoveredCount', { count: data.restored_count }), 'success');
      }
    } catch {
      if (Number(window.localStorage.getItem('activeProjectId')) === projectId) {
        showSnackbar(t('bulkDelete.recoveryFailed'), 'error');
      }
    } finally {
      recoveringBulk.current = false;
    }
  };

  const {
    importDialogOpen,
    importStartDialogOpen,
    exportDialogOpen,
    exportDialogInitialScope,
    importState,
    hasImportableEntries,
    confirmUpdates,
    setConfirmUpdates,
    handleImportFileTrigger,
    handleImportFileSelected,
    importPreparing,
    progressLabel,
    handleExportCurrentCrop,
    handleExportAllCrops,
    handleOpenExportDialog,
    handleExport,
    handleImportStart,
    handleImportDialogClose,
    setImportStartDialogOpen,
    setExportDialogOpen,
  } = useCropImportExport({
    exportViewRef,
    activeProjectId,
    projectName: activeProjectMembership?.project_name,
    selectedCrop,
    refreshCropsAfterImport: (projectId) => loadCrops(undefined, projectId),
    showSnackbar,
  });

  const onPublicLibraryImportSuccess = useCallback(async (crop: Crop) => {
    replaceSavedCrop(crop);
    if (crop.id !== undefined) {
      updateSelectedCropId(crop.id, 'internal');
    }
    await fetchCrops(crop);
  }, [fetchCrops, replaceSavedCrop, updateSelectedCropId]);

  const onClearFormForLibrary = useCallback(() => {
    setShowForm(false);
    setEditingCrop(undefined);
  }, []);

  const {
    publicLibraryOpen,
    setPublicLibraryOpen,
    publicLibraryLoading,
    publicLibraryError,
    publicCrops,
    publicLibraryImportingId,
    publicLibraryInitialSelectedId,
    publicLibraryInitialQuery,
    publishingCropId,
    searchPublicLibrary,
    refreshPublicCrops,
    handleOpenPublicLibrary,
    varietyImport, setVarietyImport, handleVarietyImportSuccess,
    importLink,
    setImportLink,
    publicLibraryHasImported,
    noteBatchImport,
    handleImportLinkSuccess,
    handleImportPublicCrop,
    handlePublishCurrentCrop,
    handleLinkPublicCrop,
    handleSyncPublicCrop,
    handleUnlinkPublicCrop,
  } = usePublicCropLibrary({
    shouldShowProjectRequiredState,
    selectedCrop,
    onImportSuccess: onPublicLibraryImportSuccess,
    onPublicCropStatusChange: fetchCrops,
    onClearForm: onClearFormForLibrary,
    showSnackbar,
  });

  const [publishWizardOpen, setPublishWizardOpen] = useState(false);
  const publishWizardFocusRef = useRef<{ origin: HTMLElement | null; returnRowId?: string } | null>(null);
  const [unlinkCrop, setUnlinkCrop] = useState<Crop | null>(null);
  const cropsById = useMemo(() => indexCropsById(crops), [crops]);
  // "Verknüpfte Sorten bleiben verknüpft." is only worth saying when there are some.
  const unlinkCropHasLinkedVarieties = useMemo(() => {
    if (!unlinkCrop || (unlinkCrop.variety ?? '').trim()) {
      return false;
    }
    const speciesKey = getCropGroupKey(unlinkCrop, cropsById);
    return crops.some((candidate) => (
      candidate.id !== unlinkCrop.id
      && Boolean((candidate.variety ?? '').trim())
      && (
        (unlinkCrop.id != null && candidate.general_crop === unlinkCrop.id)
        || getCropGroupKey(candidate, cropsById) === speciesKey
      )
      && Boolean(candidate.source_public_crop || candidate.owned_public_crop_id)
    ));
  }, [crops, cropsById, unlinkCrop]);

  const [unlinkError, setUnlinkError] = useState('');
  const [unlinkSubmitting, setUnlinkSubmitting] = useState(false);

  const closeUnlinkDialog = useCallback(() => {
    setUnlinkCrop(null);
    setUnlinkError('');
  }, []);

  const handleConfirmUnlink = useCallback(async () => {
    const crop = unlinkCrop;
    if (!crop) return;
    setUnlinkSubmitting(true);
    setUnlinkError('');
    const unlinked = await handleUnlinkPublicCrop(crop, setUnlinkError);
    setUnlinkSubmitting(false);
    if (unlinked) closeUnlinkDialog();
  }, [closeUnlinkDialog, handleUnlinkPublicCrop, unlinkCrop]);

  // Only a general Kultur has Sorten to offer: the group members of a Sorte
  // are its siblings, which are published from their own page.
  const publishWizardVarieties = useMemo(() => {
    if (!selectedCrop || (selectedCrop.variety ?? '').trim()) {
      return [];
    }
    const speciesKey = getCropGroupKey(selectedCrop, cropsById);
    return crops.filter((candidate) => (
      candidate.id !== selectedCrop.id
      && Boolean((candidate.variety ?? '').trim())
      && (
        (selectedCrop.id != null && candidate.general_crop === selectedCrop.id)
        || getCropGroupKey(candidate, cropsById) === speciesKey
      )
    ));
  }, [crops, cropsById, selectedCrop]);

  // The contributor's own withdrawn entry comes back with one confirmation: the
  // wizard would open its field-by-field sync, which needs a published entry.
  const [republishOpen, setRepublishOpen] = useState(false);

  // Publishing, republishing and pushing changes all write to the shared
  // library, which the guest demo cannot; pulling an update stays available.
  const handleRequestPublishCrop = useCallback((returnRowId?: string) => {
    if (blockInGuestDemo('publishCrop')) {
      return;
    }
    if (selectedCrop?.can_republish_public_crop) {
      setRepublishOpen(true);
    } else {
      publishWizardFocusRef.current = {
        origin: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        returnRowId,
      };
      setPublishWizardOpen(true);
    }
  }, [blockInGuestDemo, selectedCrop?.can_republish_public_crop, setRepublishOpen, setPublishWizardOpen]);

  const restorePublishWizardFocus = useCallback(() => {
    const target = publishWizardFocusRef.current;
    publishWizardFocusRef.current = null;
    if (!target) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const { origin, returnRowId } = target;
      if (origin && origin !== document.body && origin.isConnected && !origin.matches(':disabled, [aria-disabled="true"]')) {
        origin.focus({ preventScroll: true });
      }
      // Refreshing library status can replace the opener with a read-only icon.
      if (returnRowId && document.activeElement === document.body) {
        document.getElementById(returnRowId)?.focus({ preventScroll: true });
      }
    });
  }, []);

  const handleRequestUnlinkPublicCrop = useCallback((crop: Crop) => {
    if (!blockInGuestDemo('unlinkPublicCrop')) {
      setUnlinkCrop(crop);
    }
  }, [blockInGuestDemo]);

  // Keep the entry's own original language rather than guessing from the
  // current UI language, which could retag e.g. an entry published in `en`
  // while the contributor is now browsing in `de`.
  const republishLanguageCode = normalizeLanguageTag(selectedCrop?.source_public_crop_original_language)
    ?? normalizeLanguageTag(i18n.language)
    ?? FALLBACK_LANGUAGE;
  const republishAsGeneral = !(selectedCrop?.variety ?? '').trim();

  const handleConfirmRepublish = useCallback(({
    cropSpeciesId,
    proposedProvenance,
  }: {
    cropSpeciesId?: number;
    proposedProvenance?: Record<string, import('../api/types').PublicCropProposedProvenance>;
  }) => {
    setRepublishOpen(false);
    if (!selectedCrop) return;
    void handlePublishCurrentCrop(Boolean(user?.public_library_terms_accepted), {
      cropSpeciesId: cropSpeciesId ?? selectedCrop.crop_species ?? undefined,
      originalLanguageCode: republishLanguageCode,
      publishAsGeneral: republishAsGeneral,
      ...(proposedProvenance ? { proposedProvenance } : {}),
    });
  }, [
    handlePublishCurrentCrop,
    republishAsGeneral,
    republishLanguageCode,
    setRepublishOpen,
    selectedCrop,
    user?.public_library_terms_accepted,
  ]);

  const handlePublishingWizardPublish = useCallback(async (data: {
    acceptedPublicLibraryTerms: boolean;
    cropSpeciesId?: number;
    originalLanguageCode: string;
    publishAsGeneral?: boolean;
    varieties?: PublishVarietySelection[];
    healthMappings?: StagedPlantHealthMapping[];
    fieldUpdates?: import('../api/types').PublishInlineFieldUpdates;
    cropUpdatedAt?: string;
    varietyParent?: import('../api/types').VarietyParentPublicationDecision;
    proposedProvenance?: Record<string, import('../api/types').PublicCropProposedProvenance>;
    proposalReason?: string;
    onError?: (message: string, code?: string) => void;
  }) => {
    const hasFieldUpdates = Boolean(data.fieldUpdates && Object.keys(data.fieldUpdates).length > 0);
    const success = await handlePublishCurrentCrop(data.acceptedPublicLibraryTerms, {
      cropSpeciesId: data.cropSpeciesId,
      originalLanguageCode: data.originalLanguageCode,
      publishAsGeneral: data.publishAsGeneral,
      varieties: data.varieties,
      varietyParent: data.varietyParent,
      onError: data.onError,
      ...(data.healthMappings?.length ? { healthMappings: data.healthMappings } : {}),
      ...(hasFieldUpdates ? { fieldUpdates: data.fieldUpdates } : {}),
      ...(data.healthMappings?.length || hasFieldUpdates ? { cropUpdatedAt: data.cropUpdatedAt } : {}),
      ...(data.proposedProvenance ? { proposedProvenance: data.proposedProvenance } : {}),
      ...(data.proposalReason ? { proposalReason: data.proposalReason } : {}),
    });
    if (success) setPublishWizardOpen(false);
    return success;
  }, [handlePublishCurrentCrop, setPublishWizardOpen]);

  // Unlike handlePublishingWizardPublish, this is awaited: the wizard's
  // link-confirmation view stays open (and shows the error inline) if the
  // link is rejected, e.g. because the candidate was withdrawn in the
  // meantime, instead of closing the dialog before the result is known.
  const handleLinkPublicCropSubmit = useCallback(async (
    data: Parameters<typeof handleLinkPublicCrop>[0],
  ): Promise<boolean> => {
    const success = await handleLinkPublicCrop(data);
    if (success) {
      setPublishWizardOpen(false);
    }
    return success;
  }, [handleLinkPublicCrop, setPublishWizardOpen]);

  const handleSyncPublicCropSubmit = useCallback(async (
    data: Parameters<typeof handleSyncPublicCrop>[0],
  ): Promise<PublicCropSyncSubmitResult> => {
    const result = await handleSyncPublicCrop(data);
    if (result.success) {
      setPublishWizardOpen(false);
    }
    return result;
  }, [handleSyncPublicCrop, setPublishWizardOpen]);

  // Fetch crops on mount
  useEffect(() => {
    if (shouldShowProjectRequiredState) {
      return;
    }
    fetchCrops();
  }, [fetchCrops, shouldShowProjectRequiredState]);

  useEffect(() => {
    if (shouldShowProjectRequiredState) {
      return;
    }
    const fetchPlanRequirements = async (): Promise<void> => {
      try {
        const [fieldsResponse, bedsResponse] = await Promise.all([
          fieldAPI.list(),
          bedAPI.list(),
        ]);
        setHasFields(fieldsResponse.data.results.length > 0);
        setHasBeds(bedsResponse.data.results.length > 0);
      } catch {
        setHasFields(false);
        setHasBeds(false);
      }
    };
    void fetchPlanRequirements();
  }, [shouldShowProjectRequiredState]);


  useEffect(() => {
    if (crops.length === 0) {
      return;
    }

    if (selectedCropId === undefined && !showForm) {
      const [firstCrop] = crops;
      if (firstCrop?.id !== undefined) {
        updateSelectedCropId(firstCrop.id, 'internal');
      }
      return;
    }

    if (selectedCropId !== undefined && !crops.some((crop) => crop.id === selectedCropId)) {
      updateSelectedCropId(undefined, 'internal');
    }
  }, [crops, selectedCropId, showForm, updateSelectedCropId]);

  const handleCropSelect = (crop: Crop | null) => {
    updateSelectedCropId(crop?.id, 'internal');
  };

  // Regular crop selection (sidebar browsing, filters, etc.) replaces the
  // current history entry via useSelectedCropSync — deliberately, so
  // clicking through many crops in the sidebar doesn't turn "back" into
  // stepping through each one. Clicking a row in the Varieties comparison
  // table is a more deliberate "go to this variety's page" action, so it
  // should behave like normal navigation: pushing a new history entry means
  // the back button returns to the crop page you navigated from.
  const handleVarietyRowNavigate = useCallback((crop: Crop) => {
    updateSelectedCropId(crop.id, 'internal', 'push');
  }, [updateSelectedCropId]);

  const handleAddNew = useCallback(() => {
    setEditingCrop(undefined);
    setCropFormKind('crop');
    setInitialFormDraft(undefined);
    setShowForm(true);
  }, []);

  const handleAddVariety = useCallback((speciesCrop: Crop) => {
    setEditingCrop(undefined);
    setCropFormKind('variety');
    setInitialFormDraft({
      ...buildVarietyInheritanceBaseline(speciesCrop),
      timing_windows: buildVarietyTimingWindowBaseline(speciesCrop),
      crop_species: speciesCrop.crop_species ?? null,
      general_crop: !(speciesCrop.variety || '').trim()
        ? (speciesCrop.id ?? null)
        : (speciesCrop.general_crop ?? null),
      name: speciesCrop.name,
      variety: '',
    });
    setShowForm(true);
  }, []);

  useEffect(() => {
    if (shouldShowProjectRequiredState || showForm) {
      return;
    }
    const searchParams = new URLSearchParams(location.search);
    if (searchParams.get('create') !== 'true') {
      return;
    }

    handleAddNew();
    searchParams.delete('create');
    const nextSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : '',
      },
      { replace: true },
    );
  }, [handleAddNew, location.pathname, location.search, navigate, shouldShowProjectRequiredState, showForm]);

  useEffect(() => {
    if (shouldShowProjectRequiredState || activeProjectId == null) return;
    const searchParams = new URLSearchParams(location.search);
    if (!searchParams.has(SPECIES_REVIEW_PARAM)) return;
    queueMicrotask(() => setSpeciesReviewProjectId(activeProjectId));
    searchParams.delete(SPECIES_REVIEW_PARAM);
    const nextSearch = searchParams.toString();
    navigate({ pathname: location.pathname, search: nextSearch ? `?${nextSearch}` : '' }, { replace: true });
  }, [activeProjectId, location.pathname, location.search, navigate, shouldShowProjectRequiredState]);

  const handleEdit = useCallback((crop: Crop) => {
    setDemandFocus(undefined);
    setEditingCrop(crop);
    setCropFormKind((crop.variety || '').trim() ? 'variety' : 'crop');
    setInitialFormDraft(undefined);
    setShowForm(true);
  }, []);

  const consumedEditRequestRef = useRef<string | null>(null);
  useEffect(() => {
    if (shouldShowProjectRequiredState || !selectedCrop) {
      return;
    }
    const searchParams = new URLSearchParams(location.search);
    if (searchParams.get('action') !== 'edit' || searchParams.get('cropId') !== String(selectedCrop.id)) {
      return;
    }

    // Closing the editor can rerun this effect before URL cleanup settles.
    const requestKey = `${location.key}:${selectedCrop.id}`;
    if (consumedEditRequestRef.current !== requestKey) {
      consumedEditRequestRef.current = requestKey;
      if (!showForm) {
        handleEdit(selectedCrop);
        setDemandFocus(searchParams.get('focus') ?? undefined);
      }
    }
    searchParams.delete('action');
    searchParams.delete('focus');
    const nextSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : '',
      },
      { replace: true },
    );
  }, [handleEdit, location.key, location.pathname, location.search, navigate, selectedCrop, shouldShowProjectRequiredState, showForm]);

  const handleOpenHistory = async () => {
    if (!selectedCrop?.id) {
      return;
    }
    const response = await cropAPI.history(selectedCrop.id);
    if (response.data.length === 0) {
      showSnackbar(t('history.emptyState.title'), 'info');
      return;
    }
    setHistoryItems(response.data);
    setHistoryScope('crop');
    setHistoryRestoreError(null);
    setHistoryOpen(true);
  };

  const handleRestoreVersion = async (historyId: number) => {
    setHistoryRestoreError(null);
    try {
      if (historyScope === 'project') {
        await cropAPI.projectRestore(historyId);
      } else if (historyScope === 'global') {
        await cropAPI.globalRestore(historyId);
      } else {
        if (!selectedCrop?.id) return;
        await cropAPI.restore(selectedCrop.id, historyId);
      }
      await fetchCrops();
      setHistoryOpen(false);
      showSnackbar(t('messages.restoreSuccess'), 'success');
    } catch (error) {
      setHistoryRestoreError(getCropHistoryRestoreError(error, t, measurements));
    }
  };


  const handleSave = async (crop: Crop, firstVariety?: FirstVarietyDraft) => {
    try {
      const savePayload = buildCropSavePayload(crop);
      const normalizedCropName = normalizeCropIdentityValue(crop.name);
      const existingGeneralCrop = firstVariety && normalizedCropName
        ? crops.find((candidate) => (
          normalizeCropIdentityValue(candidate.name) === normalizedCropName
          && !(candidate.variety ?? '').trim()
        ))
        : undefined;

      let savedCrop: Crop;
      if (editingCrop) {
        const response = await cropAPI.update(editingCrop.id!, savePayload as Crop);
        savedCrop = response.data;
        showSnackbar(t('messages.updateSuccess'), 'success');
      } else {
        if (existingGeneralCrop) {
          savedCrop = existingGeneralCrop;
          updateSelectedCropId(savedCrop.id, 'internal');
        } else {
          const generalCropPayload = firstVariety
            ? buildCropSavePayload({
              ...buildGeneralCropDraftForFirstVariety(
                crop,
                { copyValuesToCrop: Boolean(firstVariety.copyValuesToCrop) },
              ),
              ...(firstVariety.libraryLinkValues ?? {}),
              link_public_crop: crop.link_public_crop,
            } as Crop)
            : savePayload;
          const response = await cropAPI.create(generalCropPayload as Crop);
          savedCrop = response.data;
          // Auto-select the newly created crop
          updateSelectedCropId(savedCrop.id, 'internal');
        }

        if (firstVariety) {
          try {
            // Without a library draft the variety inherits the crop's own
            // values; with one it carries the library values and the same
            // source linking an import would produce.
            const varietyPayload = buildCropSavePayload({
              ...omitInheritedLibraryValues(crop, firstVariety.libraryLinkValues, measurements),
              link_public_crop: undefined,
              ...(firstVariety.draft ?? {}),
              id: undefined,
              name: crop.name,
              crop_species: savedCrop.crop_species ?? crop.crop_species,
              variety: firstVariety.name,
              display_color: undefined,
              display_color_override: null,
              copy_values_to_crop: firstVariety.copyValuesToCrop,
            });
            const varietyResponse = await cropAPI.create(varietyPayload as Crop);
            savedCrop = varietyResponse.data;
            updateSelectedCropId(savedCrop.id, 'internal');
            showSnackbar(t('messages.createWithVarietySuccess'), 'success');
          } catch (varietyError) {
            console.error('Error creating initial variety:', varietyError);
            showSnackbar(t('messages.createVarietyPartialError'), 'error');
          }
        } else {
          showSnackbar(t('messages.createSuccess'), 'success');
        }
      }
      replaceSavedCrop(savedCrop);
      setShowForm(false);
      setEditingCrop(undefined);
      setInitialFormDraft(undefined);
      void fetchCrops(savedCrop);
    } catch (error) {
      console.error('Error saving crop:', error);
      throw error; // Re-throw to prevent form from closing
    }
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingCrop(undefined);
    setInitialFormDraft(undefined);
  };

  const handleCloseSnackbar = () => {
    setSnackbar(prev => ({ ...prev, open: false }));
  };

  const handleCreatePlantingPlan = useCallback(() => {
    if (selectedCropId && !isMissingActiveSeason) {
      navigate(`/app/planting-plans?cropId=${selectedCropId}`);
    }
  }, [isMissingActiveSeason, navigate, selectedCropId]);
  // Touch has no hover to read why the action is locked, so there it leads to
  // the missing season and on to the new plan (#3331).
  const isCoarsePointer = useMediaQuery('(pointer: coarse)');
  const planNeedsSeasonFirst = isCoarsePointer && isMissingActiveSeason && !outletContext?.activeSeasonError;

  const firstMissingPlanRequirement = getFirstMissingCultivationPlanRequirement({
    hasFields,
    hasBeds,
    hasCrops: crops.length > 0,
  });
  const canCreatePlantingPlan = Boolean(selectedCrop) && firstMissingPlanRequirement === null && !isMissingActiveSeason;
  const handleCreateSeasonThenPlan = () => {
    // Without an area, the plan page names that step instead of opening a form.
    outletContext?.requestSeasonCreationThenOpen(firstMissingPlanRequirement
      ? '/app/planting-plans'
      : `/app/planting-plans?cropId=${selectedCropId}`);
  };
  const createPlanDisabledTooltip = isMissingActiveSeason
    ? t('buttons.createPlantingPlanMissingSeasonTooltip')
    : undefined;
  useCommandContextTag('crops');

  const goToRelativeCrop = useCallback((direction: 'next' | 'previous') => {
    if (!selectedCropId || crops.length === 0) {
      return;
    }

    const currentIndex = crops.findIndex((crop) => crop.id === selectedCropId);
    if (currentIndex === -1) {
      return;
    }

    const delta = direction === 'next' ? 1 : -1;
    const nextIndex = (currentIndex + delta + crops.length) % crops.length;
    updateSelectedCropId(crops[nextIndex]?.id, 'internal');
  }, [crops, selectedCropId, updateSelectedCropId]);

  const contextActions = useMemo<TopbarContextAction[]>(() => ([
    {
      id: 'crops-open-library',
      label: t('library.openButton'),
      ariaLabel: t('library.openButton'),
      onClick: () => {
        void handleOpenPublicLibrary();
      },
    },
    {
      id: 'crops-import',
      label: t('import.menuLabel'),
      ariaLabel: t('import.menuLabel'),
      onClick: handleImportFileTrigger,
      shortcutHint: 'Alt+I',
    },
    {
      id: 'crops-export',
      label: t('export.menuLabel'),
      ariaLabel: t('export.menuLabel'),
      onClick: handleOpenExportDialog,
      shortcutHint: 'Alt+X',
    },
  ]), [handleImportFileTrigger, handleOpenExportDialog, handleOpenPublicLibrary, t]);

  useTopbarContextActions(setTopbarContextActions, contextActions);

  const createActions = useMemo(() => [
    {
      id: 'create-crop',
      label: t('crops:buttons.addNew'),
      shortcut: 'Alt+Shift+N',
      handler: handleAddNew,
    },
  ], [handleAddNew, t]);

  useRegisterCreateActions('crops-page', createActions);

  // `focusSearch` reads searchInputRef.current in its body, and the rule cannot
  // see into the imported spec factory to know the callback is only stored, not
  // invoked, so it assumes the ref could be read during render. The ref is only
  // ever touched when the command runs.
  // eslint-disable-next-line react-hooks/refs
  const commandSpecs = useMemo(() => createCropsCommandSpecs({
    t,
    crops,
    focusSearch,
    goToRelativeCrop,
    handleCreatePlantingPlan,
    handleDelete,
    handleEdit,
    handleExportAllCrops,
    handleExportCurrentCrop,
    handleImportFileTrigger,
    selectedCrop,
    selectedCropId,
  }), [
    crops,
    focusSearch,
    goToRelativeCrop,
    handleCreatePlantingPlan,
    handleDelete,
    handleEdit,
    handleExportAllCrops,
    handleExportCurrentCrop,
    handleImportFileTrigger,
    selectedCrop,
    selectedCropId,
    t,
  ]);

  useRegisterCommands('crops-page', commandSpecs);




  if (shouldShowProjectRequiredState && missingProjectReason) {
    return (
      <PageContainer variant="xwide">
        <ProjectRequiredState reason={missingProjectReason} />
      </PageContainer>
    );
  }

  return (
    <PageContainer variant="xwide">

      {initialLoadFailed ? (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={<LoadRetryButton disabled={isCropsLoading} onClick={() => void fetchCrops()} />}
        >
          {t('messages.fetchError')}
        </Alert>
      ) : null}
      <Box sx={{ display: initialLoadFailed ? 'none' : 'flex', gap: 2, mb: 2 }}>
        <CropDetail
          key={activeProjectId ?? 'no-project'}
          projectId={activeProjectId}
          crops={crops}
          isLoading={isCropsLoading}
          selectedCropId={selectedCropId}
          onCropSelect={handleCropSelect}
          onNavigateToVariety={handleVarietyRowNavigate}
          searchInputRef={searchInputRef}
          onCreateCrop={handleAddNew}
          onImportFile={handleImportFileTrigger}
          onOpenPublicLibrary={() => {
            void handleOpenPublicLibrary();
          }}
          requestedOffer={selectedCrop && routeParams.get('cropId') === String(selectedCrop.id)
            ? routeParams.get('offer') ?? undefined : undefined}
          onCloseOffer={() => {
            const params = new URLSearchParams(location.search);
            params.delete('offer');
            navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
          }}
          onEditCrop={handleEdit}
          onEditCompanions={setCompanionOwner}
          onGrowingMethodsSaved={(saved) => {
            // The Sorten offer the methods too, so the whole list is refreshed.
            replaceSavedCrop(saved);
            void fetchCrops(saved);
          }}
          onAddVariety={handleAddVariety}
          onCreatePlan={planNeedsSeasonFirst ? handleCreateSeasonThenPlan : handleCreatePlantingPlan}
          onOpenHistory={handleOpenHistory}
          exportViewRef={exportViewRef}
          onExportCrop={handleExportCurrentCrop}
          onPublishCrop={handleRequestPublishCrop}
          onSupplierDataSaved={(saved) => {
            setCrops((previous) => previous.map((row) => row.id === saved.id ? saved : row));
          }}
          onPublicUpdateApplied={() => {
            void fetchCrops();
          }}
          onDeleteCrop={handleDelete}
          bulkSelection={bulkSelection}
          onResetColors={() => {
            if (activeProjectId && bulkSelection.colorResetSelection.length) {
              setColorResetTarget({ projectId: activeProjectId, varieties: bulkSelection.colorResetSelection });
            }
          }}
          onUnlinkPublicCrop={handleRequestUnlinkPublicCrop}
          canCreatePlan={canCreatePlantingPlan || (planNeedsSeasonFirst && Boolean(selectedCrop))}
          createPlanDisabledTooltip={createPlanDisabledTooltip}
          isPublishingCrop={Boolean(selectedCrop && publishingCropId === selectedCrop.id)}
        />
      </Box>

      <PublicCropLibraryDialog
        open={publicLibraryOpen}
        activeProjectId={activeProjectId}
        onBatchComplete={async (result) => {
          noteBatchImport(result);
          await Promise.all([fetchCrops(), refreshPublicCrops()]);
        }}
        hasImported={publicLibraryHasImported}
        loading={publicLibraryLoading}
        error={publicLibraryError}
        crops={publicCrops}
        importingId={publicLibraryImportingId}
        initialSelectedId={publicLibraryInitialSelectedId}
        initialQuery={publicLibraryInitialQuery}
        onClose={() => { setPublicLibraryOpen(false); setVarietyImport(null); }}
        onSearch={searchPublicLibrary}
        onImportVarieties={crop => setVarietyImport(crop)}
        stackedDialogOpen={Boolean(varietyImport || importLink)}
        onCloseStackedDialog={() => { setVarietyImport(null); setImportLink(null); }}
        onImport={(crop) => {
          void handleImportPublicCrop(crop);
        }}
      />

      {varietyImport ? <PublicCropVarietyImportDialog key={varietyImport.id} parent={varietyImport}
        termsAlreadyAccepted={Boolean(user?.public_library_terms_accepted)} onClose={() => setVarietyImport(null)}
        onComplete={handleVarietyImportSuccess} onWithoutVarieties={(parent) => {
          setVarietyImport(null);
          if (!parent.project_import_status) void handleImportPublicCrop(parent);
          else void refreshPublicCrops();
        }} /> : null}
      {importLink ? <ExistingCropLinkDialog key={importLink.publicCrop.id} publicCrop={importLink.publicCrop} candidates={importLink.candidates}
        termsAlreadyAccepted={Boolean(user?.public_library_terms_accepted)} onTermsAccepted={refreshUser}
        onClose={() => setImportLink(null)} onLinked={(crop) => void handleImportLinkSuccess(crop)} /> : null}
      <ConfirmationDialog
        open={Boolean(deleteDialogCrop)}
        fullWidth
        title={t('deleteDialog.title')}
        message={deleteDialogMessage}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('buttons.delete')}
        onCancel={() => {
          setDeleteDialogCrop(null);
          setDeleteDialogImpact(null);
        }}
        onConfirm={handleDeleteConfirm}
        titleSx={{ pb: 1 }}
        contentSx={{ pt: 1 }}
        messageTypographyProps={{ variant: 'body1', color: 'text.secondary' }}
        actionsSx={{ px: 3, pb: 2.5, pt: 1 }}
        cancelButtonProps={{ variant: 'outlined' }}
        confirmButtonProps={{ color: 'error', variant: 'contained' }}
      />

      <UnlinkPublicCropDialog
        open={unlinkCrop !== null}
        crop={unlinkCrop ?? undefined}
        hasLinkedVarieties={unlinkCropHasLinkedVarieties}
        errorText={unlinkError}
        submitting={unlinkSubmitting}
        onCancel={closeUnlinkDialog}
        onConfirm={() => void handleConfirmUnlink()}
      />

      <RepublishPublicCropDialog
        open={republishOpen}
        crop={selectedCrop ?? undefined}
        originalLanguageCode={republishLanguageCode}
        publishAsGeneral={republishAsGeneral}
        onCancel={() => setRepublishOpen(false)}
        onConfirm={handleConfirmRepublish}
      />

      <CropsPublishingWizardDialog
        open={publishWizardOpen}
        crop={selectedCrop}
        varieties={publishWizardVarieties}
        projectCrops={crops}
        termsAlreadyAccepted={Boolean(user?.public_library_terms_accepted)}
        publishing={Boolean(selectedCrop && publishingCropId === selectedCrop.id)}
        onClose={() => setPublishWizardOpen(false)}
        onExited={restorePublishWizardFocus}
        onCropMapped={saved => {
          setCrops(previous => previous.map(crop => crop.id === saved.id ? saved : crop));
          void fetchCrops();
        }}
        onPublish={handlePublishingWizardPublish}
        onLinkPublicCrop={handleLinkPublicCropSubmit}
        onSyncPublicCrop={handleSyncPublicCropSubmit}
      />

      {showForm ? (
        <CropForm
          crop={editingCrop}
          demandFocus={editingCrop ? demandFocus : undefined}
          crops={crops}
          onSave={handleSave}
          onEditCompanions={setCompanionOwner}
          onCancel={handleCancel}
          onSwitchToAddVariety={handleAddVariety}
          formKind={cropFormKind}
          initialDraft={initialFormDraft}
        />
      ) : null}

      {companionOwner ? <CropCompanionEditor key={companionOwner.id} crop={companionOwner} crops={crops}
        onClose={() => setCompanionOwner(null)} onSaved={() => fetchCrops()} /> : null}

      <CropsImportStartDialog
        open={importStartDialogOpen}
        onClose={() => setImportStartDialogOpen(false)}
        onFileSelected={(file) => void handleImportFileSelected(file)}
        preparing={importPreparing}
        progressLabel={progressLabel}
        t={t}
      />

      <CropsImportDialog
        open={importDialogOpen}
        importState={importState}
        progressLabel={progressLabel}
        hasImportableEntries={hasImportableEntries}
        confirmUpdates={confirmUpdates}
        onConfirmUpdatesChange={setConfirmUpdates}
        onClose={handleImportDialogClose}
        onImportStart={() => void handleImportStart()}
        t={t}
      />

      <CropsExportDialog
        open={exportDialogOpen}
        hasCurrentCrop={Boolean(selectedCrop)}
        includeView
        initialScope={exportDialogInitialScope}
        onClose={() => setExportDialogOpen(false)}
        onExport={handleExport}
        t={t}
      />

      {/* Snackbar for notifications */}

      <CropsHistoryDialog
        open={historyOpen}
        scope={historyScope}
        items={historyItems}
        crops={crops}
        selectedCropId={selectedCrop?.id}
        isMobile={isMobile}
        restoreError={historyRestoreError}
        onClose={() => setHistoryOpen(false)}
        onRestore={handleRestoreVersion}
        t={t}
      />
      {bulkTarget ? (
        <CropBulkDeletionDialog
          target={bulkTarget}
          canRestoreFromHistory={user?.memberships?.some(membership =>
            membership.project_id === bulkTarget.expected_project_id && membership.role === 'admin') ?? false}
          onClose={bulkSelection.closeTarget}
          onComplete={result => completeBulkDeletion(bulkTarget.expected_project_id, result)}
        />
      ) : null}
      {bulkLibraryUpdateTarget ? (
        <CropBulkLibraryUpdateDialog
          target={bulkLibraryUpdateTarget}
          crops={crops}
          onClose={bulkSelection.closeLibraryUpdateTarget}
          onComplete={result => completeBulkLibraryUpdate(bulkLibraryUpdateTarget.expected_project_id, result)}
          onPartialRefresh={() => {
            void loadCrops(undefined, bulkLibraryUpdateTarget.expected_project_id);
          }}
        />
      ) : null}
      {speciesReviewProjectId != null && speciesReviewProjectId === activeProjectId ? (
        <CropSpeciesReviewDialog
          projectId={speciesReviewProjectId}
          onClose={() => setSpeciesReviewProjectId(null)}
          onApplied={result => completeSpeciesReview(speciesReviewProjectId, result)}
        />
      ) : null}
      <ConfirmationDialog
        open={colorResetTarget != null && colorResetTarget.projectId === activeProjectId}
        title={t('colorReset.confirmTitle')}
        message={t('colorReset.confirm', { count: colorResetTarget?.varieties.length ?? 0 })}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('form.colorReset')}
        onCancel={() => { if (!savingColorReset) setColorResetTarget(null); }}
        onConfirm={() => void resetSelectedColors()}
        confirmButtonProps={{ disabled: savingColorReset }}
        cancelButtonProps={{ disabled: savingColorReset }}
        disableBackdropClose
      />
      <AlertSnackbar
        open={snackbar.open}
        autoHideDuration={snackbar.severity === 'error' ? undefined : 4200}
        onClose={handleCloseSnackbar}
        message={snackbar.message}
        severity={snackbar.severity}
        variant="filled"
        snackbarSx={{
          '& .MuiAlert-root': {
            borderRadius: 2,
            boxShadow: 4,
          },
        }}
        alertSx={{
          width: '100%',
          alignItems: 'center',
          fontWeight: 500,
        }}
      />
      {pendingCropDeletions.map((deletion, index) => (
        <DeleteUndoSnackbar
          key={deletion.id}
          open={deletion.visible}
          message={deletion.message}
          undoLabel={t('common:actions.undo')}
          offsetIndex={index}
          testId="crop-delete-snackbar"
          onClose={() => closePendingCropDeletionSnackbar(deletion.id)}
          onUndo={() => undoPendingCropDeletion(deletion.id)}
        />
      ))}
      {bulkUndo && bulkUndo.projectId === activeProjectId ? (
        <DeleteUndoSnackbar
          open
          message={t('bulkDelete.deleted', { count: bulkUndo.result.deleted_count })}
          undoLabel={t('common:actions.undo')}
          offsetIndex={pendingCropDeletions.length}
          testId="bulk-crop-undo-snackbar"
          onClose={() => setBulkUndo(null)}
          onUndo={() => void recoverBulkDeletion()}
        />
      ) : null}
      {colorResetUndo && colorResetUndo.projectId === activeProjectId ? (
        <DeleteUndoSnackbar
          key={colorResetUndo.token}
          open
          message={t('colorReset.done', { count: colorResetUndo.count })}
          undoLabel={t('common:actions.undo')}
          offsetIndex={pendingCropDeletions.length + (bulkUndo ? 1 : 0)}
          testId="crop-color-reset-undo"
          onClose={() => setColorResetUndo(null)}
          onUndo={() => void undoSelectedColorReset()}
        />
      ) : null}
      <SpeciesReviewUndoConfirmDialog
        confirmation={speciesReviewUndoConfirmation}
        busy={speciesReviewUndoBusy}
        onConfirm={() => void confirmSpeciesReviewUndo()}
        onCancel={cancelSpeciesReviewUndoConfirmation}
      />
      {speciesReviewUndo && speciesReviewUndo.projectId === activeProjectId ? (
        <DeleteUndoSnackbar
          key={speciesReviewUndo.batchId}
          open
          message={t('speciesReview.applied', { count: speciesReviewUndo.count })}
          undoLabel={t('common:actions.undo')}
          offsetIndex={pendingCropDeletions.length + (bulkUndo ? 1 : 0) + (colorResetUndo ? 1 : 0)}
          testId="crop-species-review-undo"
          onClose={() => setSpeciesReviewUndo(null)}
          onUndo={() => void undoSpeciesReview()}
        />
      ) : null}
    </PageContainer>
  );
}
export default Crops;
