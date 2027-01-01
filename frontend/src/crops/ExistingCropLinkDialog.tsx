import type { PublicCropImportDecision, PublicCropSyncFieldChange } from '../api/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material';
import { cropAPI, publicCropAPI, type Crop, type PublicCrop } from '../api/api';
import { useTranslation } from '../i18n';
import { getCropDisplayName } from './cropDisplay';
import { comparisonSides } from './cropMeasurements';
import { comparedGrowthDurationTypes } from './growthDurations';
import { PublicCropSyncPanel } from './PublicCropSyncPanel';
import { usePublicCropSyncPreview } from './usePublicCropSyncPreview';
import { getPublicCropTitle } from '../crop-library/publicCropDisplay';
import { extractApiErrorCode } from '../api/errors';
import { buildSafeImportSyncChoices, canKeepSyncFieldLocally, splitSyncChoices, type PublicCropSyncChoices } from './publicCropSync';
import { PublicLibraryTermsConsent } from './PublicLibraryTermsConsent';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import {
  BATCH_IMPORT_REVIEW_REASON_KEYS,
  batchImportReviewReasonValues,
  isOfficialNameCanonicalization,
  preselectedImportTarget,
  type BatchImportReviewReason,
  type CropLinkCandidate,
} from './importTargetPreselection';
import { ContributorSourceSection } from './ContributorSourceSection';
import {
  buildContributorProposedProvenance,
  contributedGroupsForFields,
  createEmptyContributorSourcesState,
  validateContributorSourcesState,
  type ContributorSourcesState,
} from '../crop-library/contributorSources';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';

export type { CropLinkCandidate };

/** The values chosen in a values-only batch comparison, with the comparison they were made on. */
export interface ChosenImportValues {
  target: { id: number; updatedAt: string };
  publicVersion: number;
  changes: PublicCropSyncFieldChange[];
  libraryFields: string[];
}

export function ExistingCropLinkDialog({ publicCrop, candidates, onClose, onLinked, termsAlreadyAccepted = false, onTermsAccepted, onDecision, decisionProgress, allowSharing = true, batchReview }: {
  decisionProgress?: string;
  batchReview?: {
    decision?: PublicCropImportDecision | null;
    reviewReason?: BatchImportReviewReason | null;
    onSkip?: () => void;
    /** Only the values of the saved decision's target and action are chosen. */
    valuesOnly?: {
      onApply: (values: ChosenImportValues) => void;
      onReset: () => void;
    };
  };
  onDecision?: (decision: PublicCropImportDecision, acceptedTerms: boolean, changes?: PublicCropSyncFieldChange[]) => void;
  publicCrop: PublicCrop;
  candidates: CropLinkCandidate[];
  onClose: () => void;
  onLinked: (crop: Crop) => void;
  termsAlreadyAccepted?: boolean;
  onTermsAccepted?: () => Promise<unknown>;
  allowSharing?: boolean;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const valuesOnly = batchReview?.valuesOnly;
  const canCreate = Boolean(publicCrop.variety?.trim() || !candidates.some(candidate => candidate.species_match));
  const savedDecision = batchReview?.decision;
  const [initialTarget] = useState<number | 'new' | undefined>(() => {
    if (savedDecision?.target_id && candidates.some(candidate => candidate.id === savedDecision.target_id && !candidate.source_public_crop)) {
      return savedDecision.target_id;
    }
    if (!candidates.length || (savedDecision && !savedDecision.target_id && canCreate)) return 'new';
    return preselectedImportTarget(candidates);
  });
  const [target, setTarget] = useState(initialTarget);
  const [mode, setMode] = useState<'copy' | 'link'>(() => savedDecision
    ? (savedDecision.link_to_library ? 'link' : 'copy')
    : onDecision || candidates.some(candidate => !candidate.source_public_crop) ? 'link' : 'copy');
  const [batchChoices, setBatchChoices] = useState<{ key: string; choices: PublicCropSyncChoices } | null>(null);
  const [explicitShares, setExplicitShares] = useState<Set<string>>(new Set());
  const [shareSnapshot, setShareSnapshot] = useState('');
  const [acceptedLicense, setAcceptedLicense] = useState(false);
  const [sourceState, setSourceState] = useState<ContributorSourcesState>(createEmptyContributorSourcesState);
  const [showTargetError, setShowTargetError] = useState(false);
  const [showUnresolvedErrors, setShowUnresolvedErrors] = useState(false);
  const [showSourceErrors, setShowSourceErrors] = useState(false);
  const [showConsentError, setShowConsentError] = useState(false);
  const [focusInvalidRequest, setFocusInvalidRequest] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [projectId] = useState(() => Number(window.localStorage.getItem('activeProjectId')));
  const hasProject = Number.isInteger(projectId) && projectId > 0;
  const [failed, setFailed] = useState<'failed' | 'projectChanged' | 'speciesRetired' | null>(null);
  const targetId = typeof target === 'number' ? target : undefined;
  const preview = usePublicCropSyncPreview(targetId, publicCrop.id, Boolean(targetId), true);
  const snapshot = preview.preview ? `${targetId}:${preview.preview.public_version}:${preview.preview.crop_updated_at}` : '';
  // The dialog re-centres when the preview arrives, so a mode click before that could be lost.
  const previewPending = targetId !== undefined && !preview.preview && !preview.loadError;
  const directSharingAllowed = allowSharing && !preview.preview?.requires_moderation;
  const changes = preview.preview?.changes.map(change => ({
    ...change, pushable: mode === 'copy' || (change.pushable && directSharingAllowed),
  })) ?? null;
  const reviewKey = `${snapshot}:${mode}`;
  const selectedCandidate = targetId !== undefined
    ? candidates.find(candidate => candidate.id === targetId)
    : undefined;
  const choices = batchReview ? buildSafeImportSyncChoices(changes ?? [], mode) : { ...preview.choices };
  if (batchReview && mode === 'link') {
    for (const change of changes ?? []) {
      if (isOfficialNameCanonicalization(selectedCandidate, change)) {
        choices[change.field] = 'library';
      }
    }
  }
  if (batchReview && savedDecision?.target_id === targetId && savedDecision?.expected_updated_at
    && savedDecision.expected_updated_at === preview.preview?.crop_updated_at
    && savedDecision.base_version === preview.preview?.public_version && savedDecision.link_to_library === (mode === 'link')) {
    for (const change of changes ?? []) {
      if (savedDecision.pull_fields?.includes(change.field)) choices[change.field] = 'library';
      else if (mode === 'copy') choices[change.field] = 'mine';
      else if (savedDecision.pin_fields?.includes(change.field)) choices[change.field] = 'local';
    }
  }
  if (batchReview && batchChoices?.key === reviewKey) Object.assign(choices, batchChoices.choices);
  if (!batchReview) {
    for (const change of changes ?? []) {
      if (mode === 'copy') {
        if (choices[change.field] === 'local') choices[change.field] = 'mine';
      } else if (choices[change.field] === 'mine' && (shareSnapshot !== snapshot || !explicitShares.has(change.field) || !change.pushable)) {
        // Only an explicit sharing choice in this linking decision may publish a value.
        choices[change.field] = canKeepSyncFieldLocally(change) ? 'local' : 'library';
      }
    }
  }
  const updateChoices = (next: PublicCropSyncChoices) => {
    if (batchReview) {
      setBatchChoices({ key: reviewKey, choices: next });
      return;
    }
    if (mode === 'link') {
      setShareSnapshot(snapshot);
      setExplicitShares(new Set((changes ?? []).filter(change => change.pushable && next[change.field] === 'mine').map(change => change.field)));
      preview.setChoices(next);
      return;
    }
    const updated = { ...preview.choices };
    for (const [field, choice] of Object.entries(next)) {
      if (choice !== choices[field]) updated[field] = choice;
    }
    preview.setChoices(updated);
  };
  const unresolvedFields = batchReview
    ? new Set((changes ?? []).filter(change => !choices[change.field]).map(change => change.field)) : undefined;
  const selection = splitSyncChoices(changes ?? [], choices, { allowLocal: mode === 'link' });
  const pushGroups = useMemo(
    () => contributedGroupsForFields(selection.pushFields),
    [selection.pushFields],
  );
  const comparedSides = comparisonSides(preview.preview?.changes ?? [], { ...publicCrop });
  const showSourceSection = mode === 'link' && !onDecision && selection.pushFields.length > 0;
  const sourceValidation = useMemo(
    () => validateContributorSourcesState(sourceState, pushGroups, t),
    [pushGroups, sourceState, t],
  );
  const needsConsent = mode === 'link' && selection.pushFields.length > 0 && !termsAlreadyAccepted;
  const hasSelectable = candidates.some(candidate => !candidate.source_public_crop);
  const canSelectAnyTarget = hasSelectable || canCreate;
  // The intro names the open decision; it follows the opening state, so choosing a target does not reflow it.
  const reviewIntro = batchReview?.reviewReason ? BATCH_IMPORT_REVIEW_REASON_KEYS[batchReview.reviewReason] : null;
  const intro = reviewIntro
    ?? (!candidates.length ? 'library.importDecision.newCrop'
      : typeof initialTarget === 'number' ? 'library.importDecision.existing'
        : hasSelectable ? 'library.importDecision.chooseExisting' : null);
  const nonCorrectableDisabledReason = submitting
    ? t('common:disabledReasons.busy')
    : candidates.length > 0 && !canSelectAnyTarget
      ? t('library.importDecision.alreadyLinked')
      : target === 'new' && (!canCreate || !hasProject)
        ? t('library.importDecision.projectChanged')
        : targetId !== undefined && !preview.preview
          ? (preview.loadError || t('library.sync.loading'))
          : '';
  const targetError = showTargetError && candidates.length > 0 && canSelectAnyTarget && target === undefined;
  const consentError = showConsentError && needsConsent && !acceptedLicense
    ? t('library.publishConfirm.acceptLicenseRequired')
    : null;
  const modeHelpKey = mode === 'copy'
    ? 'library.importDecision.copyHelp'
    : allowSharing
      ? 'library.importDecision.linkHelp'
      : target === 'new'
        ? 'library.batchImport.linkHelpNew'
        : changes?.length
          ? 'library.batchImport.linkHelp'
          : null;

  useEffect(() => {
    if (focusInvalidRequest === 0) return;
    focusFirstInvalidField([findFirstInvalidControl(formRef.current)]);
  }, [focusInvalidRequest]);

  const confirm = async () => {
    if (nonCorrectableDisabledReason || submittingRef.current) return;
    const missingTarget = candidates.length > 0 && canSelectAnyTarget && target === undefined;
    const missingUnresolved = Boolean(unresolvedFields?.size);
    const invalidSources = showSourceSection && !sourceValidation.valid;
    const missingConsent = needsConsent && !acceptedLicense;
    if (missingTarget || missingUnresolved || invalidSources || missingConsent) {
      if (missingTarget) setShowTargetError(true);
      if (missingUnresolved) setShowUnresolvedErrors(true);
      if (invalidSources) setShowSourceErrors(true);
      if (missingConsent) setShowConsentError(true);
      setFocusInvalidRequest((count) => count + 1);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setFailed(null);
    try {
      if (valuesOnly) {
        if (!targetId || !preview.preview?.crop_updated_at) return;
        valuesOnly.onApply({
          target: { id: targetId, updatedAt: preview.preview.crop_updated_at },
          publicVersion: preview.preview.public_version,
          changes: preview.preview.changes,
          libraryFields: (changes ?? []).filter(change => choices[change.field] === 'library').map(change => change.field),
        });
      } else if (onDecision) {
        onDecision({
          public_crop_id: publicCrop.id,
          base_version: targetId && preview.preview ? preview.preview.public_version : publicCrop.version,
          link_to_library: mode === 'link',
          ...(target === 'new' ? { mode: candidates.length ? 'new' : 'auto' } : {
            target_id: targetId,
            expected_updated_at: preview.preview?.crop_updated_at,
            pull_fields: mode === 'copy'
              ? (changes ?? []).filter(change => choices[change.field] !== 'mine'
                && choices[change.field] !== 'local').map(change => change.field)
              : [...selection.pullFields, ...preview.roundingFields],
            pin_fields: mode === 'link' ? selection.pinFields : [],
            push_fields: mode === 'link' ? selection.pushFields : [],
          }),
        }, needsConsent && acceptedLicense, target === 'new' ? undefined : preview.preview?.changes);
      } else if (target === 'new') {
        const response = await publicCropAPI.importToProject(publicCrop.id, candidates.length ? 'new' : undefined, {
          linkToLibrary: mode === 'link', baseVersion: publicCrop.version, expectedProjectId: projectId,
        });
        onLinked(response.data.crop);
      } else if (targetId && preview.preview) {
        const fields = preview.preview.changes.filter(change => choices[change.field] !== 'mine'
          && choices[change.field] !== 'local').map(change => change.field);
        const proposedProvenance = showSourceSection
          ? buildContributorProposedProvenance(sourceState, pushGroups)
          : undefined;
        const response = mode === 'copy'
          ? await cropAPI.copyPublicCrop(targetId, publicCrop.id, fields, preview.preview.public_version, preview.preview.crop_updated_at)
          : await cropAPI.linkPublicCrop(targetId, publicCrop.id, [...selection.pullFields, ...preview.roundingFields], preview.preview.public_version, preview.preview.crop_updated_at, selection.pinFields,
            {
              pushFields: selection.pushFields,
              acceptedPublicLibraryTerms: needsConsent && acceptedLicense,
              ...(proposedProvenance ? { proposedProvenance } : {}),
            });
        if (needsConsent && acceptedLicense) {
          void onTermsAccepted?.().catch(error => console.error('Error refreshing contribution consent:', error));
        }
        onLinked(response.data);
      }
    } catch (error) {
      setExplicitShares(new Set());
      setAcceptedLicense(false);
      setShowConsentError(false);
      const code = extractApiErrorCode(error);
      setFailed(code === 'public_crop_import_project_changed' ? 'projectChanged'
        : code === 'crop_species_retired' ? 'speciesRetired' : 'failed');
      preview.reload();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Dialog open maxWidth="sm" fullWidth onClose={submitting ? undefined : onClose}>
      <Box
        component="form"
        ref={formRef}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle>{t('library.importDecision.title')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            {decisionProgress ? <Typography role="status">{decisionProgress}</Typography> : null}
            <Typography variant="subtitle2">{getPublicCropTitle(publicCrop, i18n.resolvedLanguage ?? i18n.language, t('library.translation.missingName'))}</Typography>
            {intro ? <Typography variant="body2">{t(intro, batchImportReviewReasonValues(candidates))}</Typography> : null}
            {candidates.length && !valuesOnly ? <TextField
              select
              fullWidth
              required={canSelectAnyTarget}
              label={t('library.linkExisting.localTarget')}
              value={target ?? ''}
              error={targetError}
              helperText={targetError ? t('library.importDecision.targetRequired') : undefined}
              disabled={submitting}
              onChange={event => {
                setTarget(event.target.value === 'new' ? 'new' : Number(event.target.value));
                setShowTargetError(false);
                setShowUnresolvedErrors(false);
                setBatchChoices(null);
                setExplicitShares(new Set());
                setAcceptedLicense(false);
                setShowConsentError(false);
                setSourceState(createEmptyContributorSourcesState());
                setShowSourceErrors(false);
                setFailed(null);
              }}
            >
              {candidates.map(crop => <MenuItem key={crop.id} value={crop.id} disabled={Boolean(crop.source_public_crop)}>
                {getCropDisplayName(crop)}{crop.variety ? ` · ${crop.variety}` : ''}{crop.source_public_crop ? ` · ${t('library.linkExisting.alreadyLinked')}` : ''}
              </MenuItem>)}
              {canCreate ? <MenuItem value="new">{t('library.importConflictDialog.importAsNew')}</MenuItem> : null}
            </TextField> : null}
            {candidates.length && !hasSelectable ? <Alert severity="info">{t('library.importDecision.alreadyLinked')}</Alert> : null}
            {!valuesOnly && <RadioGroup value={mode} aria-label={t('library.importDecision.mode')} onChange={event => {
              setMode(event.target.value as 'copy' | 'link');
              setShowUnresolvedErrors(false);
              setBatchChoices(null);
              setExplicitShares(new Set());
              setAcceptedLicense(false);
              setShowConsentError(false);
              setSourceState(createEmptyContributorSourcesState());
              setShowSourceErrors(false);
            }}>
              <FormControlLabel disabled={submitting || previewPending} value="link" control={<Radio />} label={t(batchReview ? 'library.batchImport.link' : 'library.importDecision.link')} />
              <FormControlLabel disabled={submitting || previewPending} value="copy" control={<Radio />} label={t(batchReview ? 'library.batchImport.copy' : 'library.importDecision.copy')} />
            </RadioGroup>}
            {modeHelpKey ? <Alert severity="info">{t(modeHelpKey)}</Alert> : null}
            {targetId && mode === 'link' && allowSharing && !directSharingAllowed ? <Alert severity="info">{t('library.importDecision.shareUnavailable')}</Alert> : null}
            {Boolean(unresolvedFields?.size) && <Alert severity="info">{t('library.batchImport.chooseConflicts')}</Alert>}
            {targetId ? <PublicCropSyncPanel changes={changes}
              moderatorNotes={preview.preview?.moderator_notes}
              choices={choices} unresolvedFields={unresolvedFields} showUnresolvedErrors={showUnresolvedErrors} onChoicesChange={updateChoices} requiresModeration={false}
              keepMineLocally={mode === 'copy'} allowLocal={mode === 'link'} libraryOrOwn={!allowSharing && mode === 'link'}
              disabled={submitting} loadError={preview.loadError} cropValues={{ ...publicCrop }} /> : null}
            {showSourceSection ? (
              <ContributorSourceSection
                value={sourceState}
                onChange={setSourceState}
                groups={pushGroups}
                growthDurationTypes={comparedGrowthDurationTypes(comparedSides.local, comparedSides.library)}
                validation={sourceValidation}
                showErrors={showSourceErrors}
                disabled={submitting}
              />
            ) : null}
            {needsConsent ? (
              <PublicLibraryTermsConsent
                checked={acceptedLicense}
                onChange={(checked) => {
                  setAcceptedLicense(checked);
                  if (checked) setShowConsentError(false);
                }}
                error={consentError}
                disabled={submitting}
              />
            ) : null}
            {target === 'new' && !hasProject ? <Alert severity="warning">{t('library.importDecision.projectChanged')}</Alert> : null}
            {failed ? <Alert severity="error">{failed === 'speciesRetired'
              ? t('library.importSpeciesRetired', { name: getPublicCropTitle(publicCrop, i18n.resolvedLanguage ?? i18n.language, t('library.translation.missingName')) })
              : t(`library.importDecision.${failed}`)}</Alert> : null}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Button type="button" disabled={submitting} onClick={onClose}>{t('common:actions.cancel')}</Button>
          {batchReview?.onSkip && <Button type="button" disabled={submitting} onClick={batchReview.onSkip}>{t('library.batchImport.skip')}</Button>}
          {valuesOnly && <Button type="button" disabled={submitting} onClick={valuesOnly.onReset}>
            {t('library.batchImport.resetSelection')}
          </Button>}
          <DisabledActionTooltip title={nonCorrectableDisabledReason}>
            <Button type="submit" variant="contained" disabled={Boolean(nonCorrectableDisabledReason)}>
              {t(batchReview ? 'library.batchImport.applySelection' : onDecision ? 'library.varietyImport.continue' : mode === 'copy' ? 'library.importDecision.copy' : 'library.importDecision.link')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

