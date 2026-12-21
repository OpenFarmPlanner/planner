import { useEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormHelperText,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

import { cropSpeciesAPI } from '../../api/api';
import type { CropSpecies, CropSpeciesTranslation, SharedScientificNameReview } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { parseSpeciesAliasInput } from '../../crops/cropSpeciesMatching';
import { isInvalidEppoCodeInput } from '../../crops/eppoCode';
import {
  findSpeciesGroupForScientificName,
  isPlainScientificBinomial,
  scientificBinomialKey,
} from '../../crops/speciesGroups';
import { useSpeciesGroups } from '../../crops/useSpeciesGroups';
import { useTranslation } from '../../i18n';
import {
  getLanguageDisplayName,
  getOrderedSupportedLanguages,
  type SupportedLanguage,
} from '../../i18n/languages';
import { focusFirstInvalidField } from '../../utils/formValidation';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import {
  buildCropSpeciesPatch,
  extractSpeciesTranslationConflicts,
  findLanguagesMissingNameForSynonyms,
  getStoredTranslationsByLanguage,
} from '../cropSpeciesPatch';
import { SpeciesLanguageFieldRow } from './SpeciesApprovalFields';
import { SharedScientificNameWarning } from './SharedScientificNameNotice';
import { getSharedScientificNameConflict } from '../sharedScientificName';
import { SpeciesEppoFields } from './SpeciesEppoFields';
import { SpeciesGroupUnflagDialog } from './SpeciesGroupUnflagDialog';

export interface CropSpeciesEditDialogProps {
  /** The species to edit; the dialog is open while this is set and loads the species itself. */
  speciesId: number | null;
  onClose: () => void;
  onSaved: (species: CropSpecies) => void;
}

interface LoadedSpecies {
  id: number;
  species: CropSpecies | null;
}

const joinSynonyms = (translation: CropSpeciesTranslation): string => (translation.synonyms ?? []).join(', ');

interface SpeciesEditFormProps {
  species: CropSpecies;
  onClose: () => void;
  onSaved: (species: CropSpecies) => void;
}

function SpeciesEditForm({ species, onClose, onSaved }: SpeciesEditFormProps): JSX.Element {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const displayLanguage = i18n.resolvedLanguage ?? i18n.language;
  const orderedLanguages = useMemo(
    () => getOrderedSupportedLanguages(displayLanguage),
    [displayLanguage],
  );
  const storedByCode = useMemo(() => getStoredTranslationsByLanguage(species), [species]);
  const {
    speciesGroups,
    loading: speciesGroupsLoading,
    failed: speciesGroupsFailed,
  } = useSpeciesGroups(true);

  const [scientificName, setScientificName] = useState(species.scientific_name ?? '');
  const [eppoCode, setEppoCode] = useState(species.eppo_code ?? '');
  const [eppoInvalid, setEppoInvalid] = useState(false);
  const [markAsGroup, setMarkAsGroup] = useState(Boolean(species.is_species_group));
  const [unflagOpen, setUnflagOpen] = useState(false);
  const [groupChangeConfirmed, setGroupChangeConfirmed] = useState(false);
  // Set after a real duplicate signal for the new Latin name (409); the next save confirms it.
  const [sharedNameConflict, setSharedNameConflict] = useState<SharedScientificNameReview | null>(null);
  const sharedNameWarningRef = useRef<HTMLDivElement | null>(null);
  const [addedNames, setAddedNames] = useState<Record<string, string>>({});
  const [synonyms, setSynonyms] = useState<Record<string, string>>(() => Object.fromEntries(
    (species.translations ?? []).map((translation) => [translation.language_code, joinSynonyms(translation)]),
  ));
  const [nameErrors, setNameErrors] = useState<Partial<Record<SupportedLanguage, string>>>({});
  const [saving, setSaving] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'eppo' | SupportedLanguage;
  } | null>(null);

  const savingRef = useRef(false);
  const eppoInputRef = useRef<HTMLInputElement | null>(null);
  const groupWarningRef = useRef<HTMLDivElement | null>(null);
  const nameInputRefs = useRef<Partial<Record<SupportedLanguage, HTMLInputElement | null>>>({});

  const initialGroup = useMemo(() => {
    if (species.is_species_group) return null;
    if (species.species_group) {
      return { id: species.species_group.id, name: species.species_group.display_name || species.species_group.name };
    }
    const found = findSpeciesGroupForScientificName(species.scientific_name, speciesGroups);
    return found ? { id: found.id, name: found.display_name || found.name } : null;
  }, [species.is_species_group, species.scientific_name, species.species_group, speciesGroups]);

  const nextGroup = useMemo(() => {
    if (species.is_species_group) return null;
    const found = findSpeciesGroupForScientificName(scientificName, speciesGroups);
    return found ? { id: found.id, name: found.display_name || found.name } : null;
  }, [scientificName, species.is_species_group, speciesGroups]);

  // Group membership can only change with the scientific name, and the target
  // group is only known once the groups loaded; never block saving otherwise.
  const scientificNameChanged = scientificName.trim() !== (species.scientific_name ?? '').trim();
  const canCompareGroups = scientificNameChanged && !speciesGroupsLoading && !speciesGroupsFailed;

  const groupMembershipWarning = useMemo(() => {
    if (species.is_species_group || !canCompareGroups) return null;
    if (initialGroup?.id === nextGroup?.id) return null;
    if (!initialGroup && nextGroup) {
      return t('library.speciesGroup.scientificNameEntersGroup', { group: nextGroup.name });
    }
    if (initialGroup && !nextGroup) {
      return t('library.speciesGroup.scientificNameLeavesGroup', { group: initialGroup.name });
    }
    if (initialGroup && nextGroup) {
      return t('library.speciesGroup.scientificNameSwitchesGroup', {
        from: initialGroup.name,
        to: nextGroup.name,
      });
    }
    return null;
  }, [canCompareGroups, initialGroup, nextGroup, species.is_species_group, t]);

  const plainBinomial = isPlainScientificBinomial(scientificName);
  const collidingGroup = useMemo(() => {
    const key = scientificBinomialKey(scientificName);
    if (!key) return null;
    return speciesGroups.find(
      (group) => group.id !== species.id && scientificBinomialKey(group.scientific_name) === key,
    ) ?? null;
  }, [scientificName, species.id, speciesGroups]);
  const canFlagAsGroup = species.status === 'published' && plainBinomial && !collidingGroup;

  useEffect(() => {
    if (!invalidFocusRequest || saving) return;
    const target = invalidFocusRequest.target === 'eppo'
      ? eppoInputRef.current
      : nameInputRefs.current[invalidFocusRequest.target];
    focusFirstInvalidField([target]);
  }, [invalidFocusRequest, saving]);

  const requestInvalidFocus = (target: 'eppo' | SupportedLanguage): void => {
    setInvalidFocusRequest((previous) => ({ seq: (previous?.seq ?? 0) + 1, target }));
  };

  const clearNameError = (code: SupportedLanguage): void => {
    setNameErrors((previous) => {
      if (!previous[code]) return previous;
      const next = { ...previous };
      delete next[code];
      return next;
    });
  };

  const save = async (): Promise<void> => {
    if (savingRef.current) return;

    const nextEppoInvalid = isInvalidEppoCodeInput(eppoCode);
    const missingNameLanguages = findLanguagesMissingNameForSynonyms(
      species,
      { addedNames, synonyms },
      orderedLanguages,
    );
    const nextNameErrors: Partial<Record<SupportedLanguage, string>> = {};
    for (const code of missingNameLanguages) {
      nextNameErrors[code] = t('library.speciesEditor.nameRequiredForSynonyms');
    }

    if (nextEppoInvalid || missingNameLanguages.length > 0) {
      setEppoInvalid(nextEppoInvalid);
      setNameErrors(nextNameErrors);
      const firstTarget: 'eppo' | SupportedLanguage | undefined = nextEppoInvalid
        ? 'eppo'
        : orderedLanguages.find((code) => Boolean(nextNameErrors[code]));
      if (firstTarget) requestInvalidFocus(firstTarget);
      return;
    }

    if (groupMembershipWarning && !groupChangeConfirmed) {
      setGroupChangeConfirmed(true);
      groupWarningRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    const patch = buildCropSpeciesPatch(species, {
      scientificName,
      eppoCode,
      addedNames,
      synonyms,
      isSpeciesGroup: markAsGroup && canFlagAsGroup ? true : undefined,
    });
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const response = sharedNameConflict !== null
        ? await cropSpeciesAPI.update(species.id, patch, { confirmSharedScientificName: true })
        : await cropSpeciesAPI.update(species.id, patch);
      showGlobalSnackbar({ message: t('library.speciesEditor.saveSuccess'), severity: 'success' });
      onSaved(response.data);
      onClose();
    } catch (error) {
      const sharedName = getSharedScientificNameConflict(error);
      const conflicts = extractSpeciesTranslationConflicts(error);
      if (sharedName) {
        setSharedNameConflict(sharedName);
        sharedNameWarningRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      } else if (conflicts.length > 0) {
        const conflictErrors: Partial<Record<SupportedLanguage, string>> = {};
        for (const conflict of conflicts) {
          conflictErrors[conflict.languageCode] = t('library.speciesEditor.duplicateNameError', {
            species: conflict.speciesName,
          });
        }
        setNameErrors(conflictErrors);
        const firstConflict = orderedLanguages.find((code) => Boolean(conflictErrors[code]));
        if (firstConflict) requestInvalidFocus(firstConflict);
      } else {
        showGlobalSnackbar({ message: t('library.speciesEditor.saveError'), severity: 'error' });
      }
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void save();
  };

  const membershipSummary = species.is_species_group
    ? t('library.speciesGroup.isGroupSummary', { count: species.species_group?.member_count ?? 1 })
    : species.species_group
      ? t('library.speciesGroup.belongsToSummary', {
        group: species.species_group.display_name || species.species_group.name,
        count: species.species_group.member_count,
      })
      : null;

  return (
    <>
      <Box
        component="form"
        noValidate
        onSubmit={handleSubmit}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <Alert severity="info">{t('library.speciesEditor.notice')}</Alert>
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                {species.display_name || species.name}
              </Typography>
              {membershipSummary ? (
                <Typography variant="body2" color="text.secondary" data-testid="species-group-membership-summary">
                  {membershipSummary}
                </Typography>
              ) : null}
            </Box>
            <SpeciesEppoFields
              eppoCode={eppoCode}
              onEppoCodeChange={(value) => {
                setEppoCode(value);
                setEppoInvalid(false);
              }}
              invalid={eppoInvalid}
              disabled={saving}
              inputRef={eppoInputRef}
            />
            <TextField
              label={t('library.speciesEditor.scientificNameLabel')}
              value={scientificName}
              onChange={(event) => {
                setScientificName(event.target.value);
                setGroupChangeConfirmed(false);
                setSharedNameConflict(null);
              }}
              disabled={saving}
              slotProps={{ htmlInput: { maxLength: 200, lang: 'la' } }}
              fullWidth
            />
            {sharedNameConflict ? (
              <SharedScientificNameWarning
                signals={sharedNameConflict.duplicate_signals}
                species={sharedNameConflict.species}
                alertRef={sharedNameWarningRef}
              />
            ) : null}
            {groupMembershipWarning ? (
              <Alert severity="warning" ref={groupWarningRef} data-testid="species-group-change-warning">
                {groupMembershipWarning}
              </Alert>
            ) : null}
            {species.status === 'published' ? (
              species.is_species_group ? (
                <Box>
                  <Button
                    type="button"
                    variant="outlined"
                    color="warning"
                    size="small"
                    disabled={saving}
                    onClick={() => setUnflagOpen(true)}
                    data-testid="open-unflag-species-group"
                  >
                    {t('library.speciesGroup.unflagButton')}
                  </Button>
                </Box>
              ) : (
                <Box>
                  <FormControlLabel
                    control={(
                      <Checkbox
                        checked={markAsGroup && canFlagAsGroup}
                        disabled={saving || !canFlagAsGroup}
                        onChange={(event) => setMarkAsGroup(event.target.checked)}
                      />
                    )}
                    label={t('library.speciesGroup.flagLabel')}
                  />
                  {!canFlagAsGroup ? (
                    <FormHelperText>
                      {collidingGroup
                        ? t('library.speciesGroup.flagExistsForBinomial', {
                          group: collidingGroup.display_name || collidingGroup.name,
                        })
                        : t('library.speciesGroup.flagRequiresPlainBinomial')}
                    </FormHelperText>
                  ) : null}
                </Box>
              )
            ) : null}
            <Stack spacing={2.5}>
              {orderedLanguages.map((languageCode) => {
                const languageLabel = getLanguageDisplayName(languageCode, displayLanguage);
                const stored = storedByCode.get(languageCode);
                const commonNameValue = addedNames[languageCode] ?? '';
                const synonymsValue = synonyms[languageCode] ?? '';
                const hasName = Boolean(stored || commonNameValue.trim());
                const hasSynonymText = Boolean(synonymsValue.trim());
                const synonymsDisabled = !hasName && !hasSynonymText;

                return (
                  <SpeciesLanguageFieldRow
                    key={languageCode}
                    languageCode={languageCode}
                    languageLabel={languageLabel}
                    readOnlyCommonName={stored ? stored.common_name : null}
                    commonName={commonNameValue}
                    onCommonNameChange={(value) => {
                      setAddedNames((previous) => ({ ...previous, [languageCode]: value }));
                      clearNameError(languageCode);
                    }}
                    commonNameError={nameErrors[languageCode]}
                    commonNameInputRef={(element) => {
                      nameInputRefs.current[languageCode] = element;
                    }}
                    synonyms={synonymsValue}
                    onSynonymsChange={(value) => {
                      setSynonyms((previous) => ({ ...previous, [languageCode]: value }));
                      if (!stored && !commonNameValue.trim() && parseSpeciesAliasInput(value).length === 0) {
                        clearNameError(languageCode);
                      }
                    }}
                    synonymsDisabled={synonymsDisabled}
                    synonymsHelperText={synonymsDisabled
                      ? t('library.speciesEditor.synonymsNameRequiredHint')
                      : undefined}
                    disabled={saving}
                  />
                );
              })}
            </Stack>
            <Typography variant="body2" color="text.secondary">
              {t('library.speciesEditor.synonymsHelper')}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button type="button" onClick={onClose} variant="outlined" disabled={saving}>
            {t('library.moderation.cancel')}
          </Button>
          <DisabledActionTooltip title={saving ? t('common:disabledReasons.busy') : ''}>
            <Button type="submit" variant="contained" disabled={saving}>
              {saving
                ? t('library.moderation.saving')
                : sharedNameConflict || (groupMembershipWarning && groupChangeConfirmed)
                  ? t('library.speciesGroup.saveAnyway')
                  : t('library.speciesEditor.save')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
      <SpeciesGroupUnflagDialog
        species={unflagOpen ? species : null}
        onClose={() => setUnflagOpen(false)}
        onUnflagged={(updated) => {
          onSaved(updated);
          onClose();
        }}
      />
    </>
  );
}

/**
 * The one editor of shared crop-species data (EPPO code, Latin name,
 * synonyms), opened from the library entry form and from the moderation page.
 * It loads the species on open and saves independently of any entry.
 */
export function CropSpeciesEditDialog({ speciesId, onClose, onSaved }: CropSpeciesEditDialogProps): JSX.Element {
  const { t } = useTranslation('crops');
  const [loaded, setLoaded] = useState<LoadedSpecies | null>(null);

  useEffect(() => {
    if (speciesId === null) return undefined;
    let cancelled = false;
    cropSpeciesAPI.get(speciesId)
      .then((response) => {
        if (!cancelled) setLoaded({ id: speciesId, species: response.data });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ id: speciesId, species: null });
      });
    return () => {
      cancelled = true;
    };
  }, [speciesId]);

  const current = speciesId !== null && loaded?.id !== speciesId ? null : loaded;
  const species = current?.species ?? null;
  const failed = current !== null && species === null;

  return (
    <Dialog
      open={speciesId !== null}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ transition: { onExited: () => setLoaded(null) } }}
    >
      <DialogTitle>{t('library.speciesEditor.title')}</DialogTitle>
      {species ? (
        <SpeciesEditForm key={species.id} species={species} onClose={onClose} onSaved={onSaved} />
      ) : (
        <>
          <DialogContent dividers>
            {failed ? (
              <Alert severity="error">{t('library.speciesEditor.loadError')}</Alert>
            ) : (
              <Stack sx={{ alignItems: 'center', py: 2 }}><CircularProgress size={28} /></Stack>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, py: 2 }}>
            <Button onClick={onClose} variant="outlined">{t('library.moderation.cancel')}</Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}
