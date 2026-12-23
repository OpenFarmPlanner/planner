import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

import { cropSpeciesAPI, publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type { CropSpecies, PublicCrop, PublicCropSpeciesRelinkResponse } from '../../api/types';
import { CropSpeciesPicker } from '../../crops/CropSpeciesPicker';
import { retiredSpeciesNameMessage } from '../../crops/speciesProposalErrors';
import {
  getCropSpeciesOptionLabel,
  buildSpeciesApprovalPayload,
  createEmptySpeciesApprovalTranslations,
  getInitialSpeciesApprovalTranslations,
  type RequiredSpeciesLanguage,
  type SpeciesApprovalTranslation,
  type SpeciesApprovalTranslations,
} from '../../crops/cropSpeciesMatching';
import { AppTooltip } from '../../components/AppTooltip';
import { useCropSpeciesOptions } from '../../crops/useCropSpeciesOptions';
import { useSubmitFieldErrors } from '../../hooks/useSubmitFieldErrors';
import { useTranslation } from '../../i18n';
import { SpeciesApprovalFields } from './SpeciesApprovalFields';

interface PublicCropSpeciesRelinkDialogProps {
  open: boolean;
  crop: PublicCrop | null;
  onClose: () => void;
  onRelinked: (result: PublicCropSpeciesRelinkResponse, speciesLabel: string) => void | Promise<void>;
  /**
   * Renaming a variety mutates a locked identity field, so it needs the same
   * admin gate the ordinary edit form uses (`public_crop_identity_admin_required`)
   * — a plain moderator can still relink the species alone. False disables the
   * variety field instead of hiding it, matching the edit form's own pattern.
   * Irrelevant (the field never renders) for an entry with a blank variety —
   * see `isVarietyEntry` below.
   */
  varietyEditable: boolean;
}

/** Backend rejections that belong on the picker rather than in a snackbar. */
const INLINE_ERROR_KEYS: Record<string, string> = {
  public_crop_variety_conflict: 'library.relinkSpecies.conflictError',
  crop_species_unchanged: 'library.relinkSpecies.unchangedError',
  crop_species_rejected: 'library.relinkSpecies.rejectedError',
  crop_species_retired: 'library.relinkSpecies.retiredError',
  duplicate_crop_species: 'library.relinkSpecies.duplicateSpeciesError',
  // Belt-and-braces: the variety field is already disabled for a
  // non-admin, so this should not normally fire from this dialog.
  public_crop_identity_admin_required: 'library.relinkSpecies.varietyAdminOnly',
};

const languageCodeOf = (i18nLanguage: string): string => (i18nLanguage || 'de').split('-')[0];

/**
 * Moderators' "Andere Kulturart zuordnen" dialog for a published Sorte.
 *
 * Corrects a `crop_species` mapping, optionally together with the `variety`
 * label — splitting a too-general species (e.g. "Gurke") into more specific
 * ones usually means each Sorte's variety needs relabelling in the same step,
 * not just moving it. The entry's `name` stays locked, and the species it is
 * moved off of stays available for whatever else legitimately maps to it.
 *
 * The picker is the same one the publishing wizard uses, including its
 * "propose a new species" affordance, plus (moderator-only, via
 * `useCropSpeciesOptions`'s `includeProposed`) every species someone already
 * proposed. Either way, a target species that is still `proposed` is
 * self-approved right here rather than parked behind a manual detour through
 * the moderation queue: a moderator who can open this dialog already has
 * approval authority, so submitting collects the same two required
 * translations the moderation queue's own approval dialog asks for, approves
 * the species, and relinks in one step.
 */
export function PublicCropSpeciesRelinkDialog({
  open,
  crop,
  onClose,
  onRelinked,
  varietyEditable,
}: PublicCropSpeciesRelinkDialogProps) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const {
    species, loading: speciesLoading, loaded: speciesLoaded, addSpecies,
  } = useCropSpeciesOptions(open, true);
  const [selectedSpecies, setSelectedSpecies] = useState<CropSpecies | null>(null);
  const [speciesInputValue, setSpeciesInputValue] = useState('');
  const [proposalName, setProposalName] = useState<string | null>(null);
  const [varietyDraft, setVarietyDraft] = useState('');
  const [approvalTranslations, setApprovalTranslations] = useState<SpeciesApprovalTranslations>(
    createEmptySpeciesApprovalTranslations,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');
  // Guards the species-prefill effect below so it runs exactly once per open
  // session — a later `species` refresh must never clobber what the
  // moderator has since picked.
  const prefilledSpeciesRef = useRef(false);
  const submittingRef = useRef(false);

  const isProposing = Boolean(proposalName?.trim()) && !selectedSpecies;
  const needsApproval = isProposing || selectedSpecies?.status === 'proposed';
  const missingName = (language: RequiredSpeciesLanguage): string => (
    needsApproval && !approvalTranslations[language].commonName.trim()
      ? t('library.moderation.species.commonNameRequired')
      : ''
  );
  // In the order of the fields in the dialog.
  const fields = useSubmitFieldErrors({
    species: selectedSpecies || isProposing ? '' : t('library.relinkSpecies.speciesRequired'),
    de: missingName('de'),
    en: missingName('en'),
    fr: missingName('fr'),
    es: missingName('es'),
  });
  const resetFields = fields.reset;

  useEffect(() => {
    if (open) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    resetFields();
    setSelectedSpecies(null);
    setSpeciesInputValue('');
    setProposalName(null);
    setApprovalTranslations(createEmptySpeciesApprovalTranslations());
    setErrorText('');
    /* eslint-enable react-hooks/set-state-in-effect */
    prefilledSpeciesRef.current = false;
  }, [open, resetFields]);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setVarietyDraft(crop?.variety ?? '');
  }, [open, crop]);

  useEffect(() => {
    if (!open || !speciesLoaded || prefilledSpeciesRef.current) return;
    prefilledSpeciesRef.current = true;
    // Preselected with the entry's current species: the moderator is
    // correcting *from* it, and leaving it as-is while only relabelling the
    // variety must not require re-picking it.
    const currentSpecies = species.find((option) => option.id === crop?.crop_species) ?? null;
    if (!currentSpecies) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setSelectedSpecies(currentSpecies);
    setSpeciesInputValue(getCropSpeciesOptionLabel(currentSpecies));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, speciesLoaded, species, crop]);

  const currentSpeciesLabel = crop?.crop_species_name || t('library.relinkSpecies.noCurrentSpecies');
  // A blank variety is the species-level "general" entry
  // (`find_general_public_crop` keys off exactly this), not "a Sorte with no
  // name yet" — offering to fill one in here would silently turn it into a
  // named variety instead of correcting a mapping, which is a different,
  // bigger edit this dialog does not make.
  const isVarietyEntry = Boolean((crop?.variety ?? '').trim());

  const handleSpeciesChange = useCallback((value: CropSpecies | null) => {
    setSelectedSpecies(value);
    setErrorText('');
    // A pending species picked straight from the list needs the same
    // approval translations a freshly typed one does; existing ones are
    // preselected so the moderator only fills in what is actually missing.
    setApprovalTranslations(
      value?.status === 'proposed'
        ? getInitialSpeciesApprovalTranslations(value, value.name, languageCodeOf(i18n.language))
        : createEmptySpeciesApprovalTranslations(),
    );
  }, [i18n.language]);

  const handleProposalNameChange = useCallback((name: string | null) => {
    setProposalName(name);
    if (!name) return;
    setSelectedSpecies(null);
    setErrorText('');
    setApprovalTranslations(getInitialSpeciesApprovalTranslations(null, name, languageCodeOf(i18n.language)));
  }, [i18n.language]);

  const handleInputValueChange = useCallback((value: string) => {
    setSpeciesInputValue(value);
  }, []);

  const handleVarietyChange = useCallback((value: string) => {
    setVarietyDraft(value);
    setErrorText('');
  }, []);

  const handleApprovalTranslationChange = useCallback((
    languageCode: RequiredSpeciesLanguage, patch: Partial<SpeciesApprovalTranslation>,
  ) => {
    setApprovalTranslations((previous) => ({
      ...previous,
      [languageCode]: { ...previous[languageCode], ...patch },
    }));
    setErrorText('');
  }, []);

  const { validate } = fields;
  const handleSubmit = useCallback(async (): Promise<void> => {
    if (!crop || submittingRef.current || !validate()) return;
    submittingRef.current = true;
    setSubmitting(true);
    setErrorText('');
    // Approving a still-pending species is the step most likely to fail on
    // its own (a name that collides with an already-published species, a
    // translation left blank) — after it succeeds, the retry must reuse the
    // now-published species instead of proposing a duplicate.
    let approvalAttempted = false;
    try {
      let target = selectedSpecies;
      if (!target && proposalName?.trim()) {
        // Routed through the existing "Kulturart vorschlagen" endpoint so this
        // never becomes a second way to create a species.
        const proposal = await cropSpeciesAPI.propose(proposalName.trim(), languageCodeOf(i18n.language));
        target = proposal.data;
        addSpecies(target);
        setSelectedSpecies(target);
        setProposalName(null);
        setSpeciesInputValue(getCropSpeciesOptionLabel(target));
      }
      if (!target) return;
      if (target.status === 'proposed') {
        approvalAttempted = true;
        const approved = await cropSpeciesAPI.approve(
          target.id,
          '',
          buildSpeciesApprovalPayload(approvalTranslations),
        );
        target = approved.data;
        addSpecies(target);
        setSelectedSpecies(target);
        setSpeciesInputValue(getCropSpeciesOptionLabel(target));
        // Approval itself succeeded — a relink failure past this point is not
        // an approval failure, and must not be reported as one.
        approvalAttempted = false;
      }
      const response = await publicCropAPI.relinkSpecies(
        crop.id,
        target.id,
        varietyEditable && isVarietyEntry ? { variety: varietyDraft.trim() } : undefined,
      );
      await onRelinked(response.data, getCropSpeciesOptionLabel(target));
    } catch (error) {
      const inlineKey = INLINE_ERROR_KEYS[extractApiErrorCode(error) ?? ''];
      setErrorText(retiredSpeciesNameMessage(error, t) ?? t(
        inlineKey
        ?? (approvalAttempted ? 'library.relinkSpecies.approvalFailedError' : 'library.relinkSpecies.error'),
      ));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    addSpecies, approvalTranslations, crop, i18n.language, isVarietyEntry, onRelinked, proposalName,
    selectedSpecies, t, validate, varietyDraft, varietyEditable,
  ]);

  // Mirrors the backend's `crop_species_unchanged` rule: the request only carries
  // a variety when it is editable, so only then does the variety count.
  const varietyIsSubmitted = varietyEditable && isVarietyEntry;
  const isUnchanged = Boolean(crop)
    && selectedSpecies?.id === crop?.crop_species
    && (!varietyIsSubmitted || varietyDraft.trim() === (crop?.variety ?? ''));
  // Not correctable in the form, so the button stays disabled and says why.
  const blockedReason = isUnchanged
    ? t('library.relinkSpecies.unchangedTooltip')
    : speciesLoading ? t('common:messages.loading') : '';
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void handleSubmit();
  };
  // noValidate keeps the browser's validation bubble from replacing the field errors.
  const formProps = { component: 'form' as const, noValidate: true, onSubmit: submit };

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      maxWidth={needsApproval ? 'md' : 'sm'}
      fullWidth
      slotProps={{ paper: formProps }}
    >
      <DialogTitle>{t('library.relinkSpecies.title')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {t('library.relinkSpecies.description', { name: crop?.display_name || crop?.name || '' })}
          </Typography>
          <Typography variant="body2">
            {t('library.relinkSpecies.currentSpeciesLabel')}
            {': '}
            {currentSpeciesLabel}
          </Typography>
          <CropSpeciesPicker
            species={species}
            loading={speciesLoading}
            value={selectedSpecies}
            onChange={handleSpeciesChange}
            inputValue={speciesInputValue}
            onInputValueChange={handleInputValueChange}
            proposalName={proposalName}
            onProposalNameChange={handleProposalNameChange}
            proposing={submitting}
            required
            inputRef={fields.inputRefFor('species')}
            errorText={fields.messageFor('species') || undefined}
          />
          {needsApproval ? (
            <>
              <Typography variant="body2" color="text.secondary">
                {isProposing
                  ? t('library.relinkSpecies.proposalHint', { name: proposalName?.trim() ?? '' })
                  : t('library.relinkSpecies.pendingSpeciesHint', {
                    name: selectedSpecies ? getCropSpeciesOptionLabel(selectedSpecies) : '',
                  })}
              </Typography>
              <SpeciesApprovalFields
                translations={approvalTranslations}
                onChange={handleApprovalTranslationChange}
                disabled={submitting}
                nameInputRefFor={fields.inputRefFor}
                nameErrors={{
                  de: fields.messageFor('de'),
                  en: fields.messageFor('en'),
                  fr: fields.messageFor('fr'),
                  es: fields.messageFor('es'),
                }}
              />
            </>
          ) : null}
          {isVarietyEntry ? (
            <TextField
              label={t('form.variety')}
              placeholder={t('form.varietyPlaceholder')}
              value={varietyDraft}
              onChange={(event) => handleVarietyChange(event.target.value)}
              disabled={submitting || !varietyEditable}
              helperText={varietyEditable ? undefined : t('library.relinkSpecies.varietyAdminOnly')}
              fullWidth
            />
          ) : null}
          {errorText ? <Alert severity="error">{errorText}</Alert> : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button variant="outlined" onClick={onClose} disabled={submitting}>
          {t('common:actions.cancel')}
        </Button>
        <AppTooltip title={blockedReason}>
          {/* A disabled button swallows hover and focus, so the tooltip hangs off a wrapper. */}
          <Box
            component="span"
            tabIndex={isUnchanged ? 0 : undefined}
            aria-label={isUnchanged ? t('library.relinkSpecies.unchangedTooltip') : undefined}
            sx={{ display: 'inline-flex' }}
          >
            <Button
              type="submit"
              variant="contained"
              disabled={submitting || Boolean(blockedReason)}
            >
              {submitting
                ? t('library.relinkSpecies.saving')
                : isProposing
                  ? t('library.relinkSpecies.submitProposal')
                  : needsApproval
                    ? t('library.relinkSpecies.submitApproval')
                    : t('library.relinkSpecies.submit')}
            </Button>
          </Box>
        </AppTooltip>
      </DialogActions>
    </Dialog>
  );
}
