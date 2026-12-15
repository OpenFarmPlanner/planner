import { useEffect, useState, type JSX } from 'react';
import {
  Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography,
} from '@mui/material';

import { cropSpeciesAPI } from '../../api/api';
import type { CropSpecies, CropSpeciesTranslation } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { isInvalidEppoCodeInput } from '../../crops/eppoCode';
import { useTranslation } from '../../i18n';
import { getLanguageDisplayName } from '../../i18n/languages';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { buildCropSpeciesPatch } from '../cropSpeciesPatch';
import { SpeciesEppoFields } from './SpeciesEppoFields';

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
  const [scientificName, setScientificName] = useState(species.scientific_name ?? '');
  const [eppoCode, setEppoCode] = useState(species.eppo_code ?? '');
  const [eppoInvalid, setEppoInvalid] = useState(false);
  const [synonyms, setSynonyms] = useState<Record<string, string>>(() => Object.fromEntries(
    (species.translations ?? []).map((translation) => [translation.language_code, joinSynonyms(translation)]),
  ));
  const [saving, setSaving] = useState(false);

  const save = async (): Promise<void> => {
    if (isInvalidEppoCodeInput(eppoCode)) {
      setEppoInvalid(true);
      return;
    }
    const patch = buildCropSpeciesPatch(species, { scientificName, eppoCode, synonyms });
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const response = await cropSpeciesAPI.update(species.id, patch);
      showGlobalSnackbar({ message: t('library.speciesEditor.saveSuccess'), severity: 'success' });
      onSaved(response.data);
      onClose();
    } catch {
      showGlobalSnackbar({ message: t('library.speciesEditor.saveError'), severity: 'error' });
      setSaving(false);
    }
  };

  return (
    <>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Alert severity="info">{t('library.speciesEditor.notice')}</Alert>
          <Typography variant="subtitle1" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
            {species.display_name || species.name}
          </Typography>
          <SpeciesEppoFields
            eppoCode={eppoCode}
            onEppoCodeChange={(value) => {
              setEppoCode(value);
              setEppoInvalid(false);
            }}
            invalid={eppoInvalid}
            disabled={saving}
          />
          <TextField
            label={t('library.speciesEditor.scientificNameLabel')}
            value={scientificName}
            onChange={(event) => setScientificName(event.target.value)}
            disabled={saving}
            slotProps={{ htmlInput: { maxLength: 200, lang: 'la' } }}
            fullWidth
          />
          {(species.translations ?? []).map((translation) => (
            <TextField
              key={translation.language_code}
              label={t('library.speciesEditor.synonymsLabel', {
                language: getLanguageDisplayName(translation.language_code, i18n.resolvedLanguage ?? i18n.language),
              })}
              value={synonyms[translation.language_code] ?? ''}
              onChange={(event) => setSynonyms((previous) => ({
                ...previous,
                [translation.language_code]: event.target.value,
              }))}
              disabled={saving}
              slotProps={{ htmlInput: { lang: translation.language_code } }}
              fullWidth
            />
          ))}
          <Typography variant="body2" color="text.secondary">
            {t('library.speciesEditor.synonymsHelper')}
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={onClose} variant="outlined" disabled={saving}>{t('library.moderation.cancel')}</Button>
        <DisabledActionTooltip title={saving ? t('common:disabledReasons.busy') : ''}>
          <Button onClick={() => void save()} variant="contained" disabled={saving}>
            {saving ? t('library.moderation.saving') : t('library.speciesEditor.save')}
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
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
