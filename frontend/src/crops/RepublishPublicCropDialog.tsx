import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  type AutocompleteInputChangeReason,
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
} from '@mui/material';

import { cropAPI, cropSpeciesAPI } from '../api/api';
import type { Crop, CropSpecies, PublicCropProposedProvenance } from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { useTranslation } from '../i18n';
import { formatCropDisplayName, getCropDisplayName } from './cropDisplay';
import { CropSpeciesPicker } from './CropSpeciesPicker';
import { getCropSpeciesOptionLabel } from './cropSpeciesMatching';
import { needsCropSpeciesSelection } from './publishChecks';
import { retiredSpeciesNameMessage } from './speciesProposalErrors';
import { findSpeciesGroupByName } from './speciesGroups';
import { cropGrowthDurationTypes } from './growthDurations';
import { useCropSpeciesSearch } from './useCropSpeciesSearch';
import { useSpeciesGroups } from './useSpeciesGroups';
import { ContributorSourceSection } from './ContributorSourceSection';
import {
  buildContributorProposedProvenance,
  contributedGroupsForCrop,
  createEmptyContributorSourcesState,
  validateContributorSourcesState,
  type ContributorSourcesState,
} from '../crop-library/contributorSources';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';

interface RepublishPublicCropDialogProps {
  open: boolean;
  crop: Crop | undefined;
  originalLanguageCode: string;
  publishAsGeneral: boolean;
  onCancel: () => void;
  /** `cropSpeciesId` is set only when the user had to choose a species here. */
  onConfirm: (data: {
    cropSpeciesId?: number;
    proposedProvenance?: Record<string, PublicCropProposedProvenance>;
  }) => void;
}

type CheckState = 'checking' | 'ready' | 'speciesRequired' | 'failed';

/**
 * Confirms "Wieder veröffentlichen" for the contributor's own withdrawn entry.
 *
 * The crop's own species link is normally reused, but it can be missing or
 * point at a species moderation has since rejected. The dialog asks the
 * backend first and, in that case, validates "Offizielle Kulturart" on submit
 * before publishing.
 */
export function RepublishPublicCropDialog({
  open,
  crop,
  originalLanguageCode,
  publishAsGeneral,
  onCancel,
  onConfirm,
}: RepublishPublicCropDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  const [checkState, setCheckState] = useState<CheckState>('checking');
  const [selectedSpecies, setSelectedSpecies] = useState<CropSpecies | null>(null);
  const [speciesInputValue, setSpeciesInputValue] = useState('');
  const [speciesSearchQuery, setSpeciesSearchQuery] = useState('');
  const [proposalName, setProposalName] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState('');
  const [showSpeciesError, setShowSpeciesError] = useState(false);
  const [sourceState, setSourceState] = useState<ContributorSourcesState>(createEmptyContributorSourcesState);
  const [showSourceErrors, setShowSourceErrors] = useState(false);
  const [focusInvalidRequest, setFocusInvalidRequest] = useState(0);
  const [previewContributedGroups, setPreviewContributedGroups] = useState<string[] | undefined>(undefined);
  // The picker only mounts once the pre-check asks for it, and MUI then resets
  // the input to the (empty) selection's label — which would wipe the crop-name
  // prefill the search starts from. That one empty reset is skipped.
  const skipMountResetRef = useRef(false);
  const proposingRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const cropId = crop?.id;
  const cropName = getCropDisplayName(crop ?? {});
  const speciesRequired = checkState === 'speciesRequired';
  const { results: speciesOptions, loading: speciesLoading } = useCropSpeciesSearch(
    speciesSearchQuery,
    open && speciesRequired,
    { excludeSpeciesGroups: true },
  );
  const { speciesGroups } = useSpeciesGroups(open && speciesRequired);
  const matchedSpeciesGroup = useMemo(
    () => (selectedSpecies ? null : findSpeciesGroupByName(speciesInputValue, speciesGroups)),
    [selectedSpecies, speciesGroups, speciesInputValue],
  );
  const sourceGroups = useMemo(
    () => contributedGroupsForCrop(crop, undefined, {
      publishAsGeneral,
      backendGroupKeys: previewContributedGroups,
    }),
    [crop, previewContributedGroups, publishAsGeneral],
  );
  const sourceValidation = useMemo(
    () => validateContributorSourcesState(sourceState, sourceGroups, t),
    [sourceGroups, sourceState, t],
  );

  useEffect(() => {
    if (!open || !cropId) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      proposingRef.current = false;
      setCheckState('checking');
      setSelectedSpecies(null);
      setSpeciesInputValue(cropName);
      setSpeciesSearchQuery(cropName);
      setProposalName(null);
      setProposeError('');
      setShowSpeciesError(false);
      setSourceState(createEmptyContributorSourcesState());
      setShowSourceErrors(false);
      setPreviewContributedGroups(undefined);
    });
    cropAPI.publishPreview(cropId, {
      original_language_code: originalLanguageCode,
      ...(publishAsGeneral ? { publish_as_general: true } : {}),
    })
      .then((response) => {
        if (cancelled) return;
        const speciesNeeded = needsCropSpeciesSelection(response.data);
        skipMountResetRef.current = speciesNeeded;
        setPreviewContributedGroups(response.data.contributed_provenance_groups);
        setCheckState(speciesNeeded ? 'speciesRequired' : 'ready');
      })
      .catch(() => {
        // The publish itself still validates and explains any rejection, so
        // a failed pre-check must not block the user.
        if (!cancelled) setCheckState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [cropId, cropName, open, originalLanguageCode, publishAsGeneral]);

  useEffect(() => {
    if (!open || !cropId || !speciesRequired || !selectedSpecies?.id) return undefined;
    let cancelled = false;
    cropAPI.publishPreview(cropId, {
      crop_species_id: selectedSpecies.id,
      original_language_code: originalLanguageCode,
      ...(publishAsGeneral ? { publish_as_general: true } : {}),
    })
      .then((response) => {
        if (!cancelled) {
          setPreviewContributedGroups(response.data.contributed_provenance_groups);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [cropId, open, originalLanguageCode, publishAsGeneral, selectedSpecies?.id, speciesRequired]);

  useEffect(() => {
    if (focusInvalidRequest === 0) return;
    focusFirstInvalidField([findFirstInvalidControl(formRef.current)]);
  }, [focusInvalidRequest]);

  const handleSpeciesInputChange = useCallback((value: string, reason?: AutocompleteInputChangeReason) => {
    const isMountReset = skipMountResetRef.current && reason === 'reset' && !value;
    skipMountResetRef.current = false;
    if (isMountReset) return;
    setProposeError('');
    setSpeciesInputValue(value);
    if (reason === 'input' || reason === 'clear') {
      setSpeciesSearchQuery(value);
    }
  }, []);

  const handleSpeciesChange = useCallback((value: CropSpecies | null) => {
    setSelectedSpecies(value);
    if (value) setShowSpeciesError(false);
  }, []);

  const handleProposalNameChange = useCallback((name: string | null) => {
    setProposalName(name);
    if (name) {
      setSelectedSpecies(null);
      setShowSpeciesError(false);
    }
  }, []);

  const speciesMissing = speciesRequired && !selectedSpecies && !proposalName;
  const sourcesInvalid = checkState !== 'checking' && sourceGroups.length > 0 && !sourceValidation.valid;

  const handleConfirm = useCallback(async () => {
    if (checkState === 'checking' || proposing || proposingRef.current) return;
    if (speciesMissing || sourcesInvalid) {
      if (speciesMissing) setShowSpeciesError(true);
      if (sourcesInvalid) setShowSourceErrors(true);
      setFocusInvalidRequest((count) => count + 1);
      return;
    }
    const proposedProvenance = buildContributorProposedProvenance(sourceState, sourceGroups);
    const extra = proposedProvenance ? { proposedProvenance } : {};
    if (!speciesRequired) {
      onConfirm(extra);
      return;
    }
    if (selectedSpecies) {
      onConfirm({ cropSpeciesId: selectedSpecies.id, ...extra });
      return;
    }
    if (!proposalName) return;
    // Same as the publishing wizard: the proposal is filed only now, so
    // cancelling the dialog never leaves a stray proposal behind.
    proposingRef.current = true;
    setProposing(true);
    setProposeError('');
    try {
      const response = await cropSpeciesAPI.propose(proposalName.trim(), originalLanguageCode);
      setSpeciesInputValue(getCropSpeciesOptionLabel(response.data));
      onConfirm({ cropSpeciesId: response.data.id, ...extra });
    } catch (error) {
      setProposeError(retiredSpeciesNameMessage(error, t)
        ?? extractApiErrorMessage(error, t, t('library.publishWizard.proposeSpeciesError')));
      setFocusInvalidRequest((count) => count + 1);
    } finally {
      proposingRef.current = false;
      setProposing(false);
    }
  }, [
    checkState,
    onConfirm,
    originalLanguageCode,
    proposalName,
    proposing,
    selectedSpecies,
    sourceGroups,
    sourceState,
    sourcesInvalid,
    speciesMissing,
    speciesRequired,
    t,
  ]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handleConfirm();
  };

  const confirmDisabled = checkState === 'checking' || proposing;
  const speciesErrorText = proposeError
    || (showSpeciesError && speciesMissing ? t('library.publishWizard.blockingReasons.missingCropSpecies') : '');

  return (
    <Dialog open={open} onClose={proposing ? undefined : onCancel} maxWidth="sm" fullWidth>
      <Box
        component="form"
        ref={formRef}
        noValidate
        onSubmit={handleSubmit}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle>{t('library.republish.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <Box component="span">
              {t('library.republish.message', { name: crop ? formatCropDisplayName(crop) : '' })}
            </Box>
            {checkState === 'checking' ? (
              <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={24} aria-label={t('common:messages.loading')} />
              </Box>
            ) : null}
            {checkState === 'failed' ? (
              <Alert severity="warning">{t('library.republish.checkError')}</Alert>
            ) : null}
            {speciesRequired ? (
              <Stack spacing={2} data-testid="republish-species-required">
                <Alert severity="info">{t('library.republish.speciesRequired')}</Alert>
                <CropSpeciesPicker
                  species={speciesOptions}
                  loading={speciesLoading}
                  value={selectedSpecies}
                  onChange={handleSpeciesChange}
                  inputValue={speciesInputValue}
                  onInputValueChange={handleSpeciesInputChange}
                  proposalName={proposalName}
                  onProposalNameChange={handleProposalNameChange}
                  proposing={proposing}
                  localCropName={cropName}
                  errorText={speciesErrorText}
                  allowProposal={!matchedSpeciesGroup}
                  required
                  serverSearched
                />
                {matchedSpeciesGroup ? (
                  <Alert severity="info" data-testid="publish-species-group-notice">
                    {t('library.publishWizard.speciesGroupNotice', {
                      name: matchedSpeciesGroup.display_name || matchedSpeciesGroup.name,
                    })}
                  </Alert>
                ) : null}
              </Stack>
            ) : null}
            {checkState !== 'checking' && sourceGroups.length > 0 ? (
              <ContributorSourceSection
                value={sourceState}
                onChange={setSourceState}
                groups={sourceGroups}
                growthDurationTypes={cropGrowthDurationTypes(crop)}
                validation={sourceValidation}
                showErrors={showSourceErrors}
                disabled={proposing}
              />
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
          <Button type="button" variant="outlined" onClick={onCancel} disabled={proposing}>
            {t('common:actions.cancel')}
          </Button>
          <Button type="submit" variant="contained" color="primary" disabled={confirmDisabled}>
            {t('library.republish.confirm')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

