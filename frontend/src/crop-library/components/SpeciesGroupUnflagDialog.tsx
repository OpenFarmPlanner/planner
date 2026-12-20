import { useEffect, useRef, useState, type JSX } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';

import { cropSpeciesAPI } from '../../api/api';
import type { CropSpecies, SpeciesGroupUnflagPreview } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';

export interface SpeciesGroupUnflagDialogProps {
  species: CropSpecies | null;
  onClose: () => void;
  onUnflagged: (species: CropSpecies) => void;
}

/**
 * Web-UI-only preview and confirmation dialog for removing the `is_species_group`
 * flag from a crop species. Lists every dependent library and project relation
 * (without private project identifiers or PII) and either splits them into
 * member-level relations or cancels.
 */
export function SpeciesGroupUnflagDialog({
  species,
  onClose,
  onUnflagged,
}: SpeciesGroupUnflagDialogProps): JSX.Element {
  const { t } = useTranslation(['crops', 'common']);
  const [fetchState, setFetchState] = useState<{
    speciesId: number;
    preview: SpeciesGroupUnflagPreview | null;
    failed: boolean;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const speciesId = species?.id ?? null;
  const currentFetch = speciesId !== null && fetchState?.speciesId === speciesId ? fetchState : null;
  const preview = currentFetch?.preview ?? null;
  const loadFailed = currentFetch?.failed ?? false;
  const loading = speciesId !== null && currentFetch === null;

  useEffect(() => {
    if (speciesId === null) return undefined;
    let cancelled = false;
    cropSpeciesAPI.unflagPreview(speciesId)
      .then((response) => {
        if (!cancelled) setFetchState({ speciesId, preview: response.data, failed: false });
      })
      .catch(() => {
        if (!cancelled) setFetchState({ speciesId, preview: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [speciesId]);

  const handleConfirm = async (): Promise<void> => {
    if (speciesId === null || !preview || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const response = await cropSpeciesAPI.unflag(speciesId, preview.total_dependent_count > 0);
      showGlobalSnackbar({
        message: t('library.speciesGroup.unflagSuccess'),
        severity: 'success',
      });
      onUnflagged(response.data.species);
      onClose();
    } catch {
      showGlobalSnackbar({
        message: t('library.speciesGroup.unflagError'),
        severity: 'error',
      });
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const hasDependents = Boolean(preview && preview.total_dependent_count > 0);
  const speciesLabel = preview?.species_display_name || species?.display_name || species?.name || '';

  return (
    <Dialog
      open={species !== null}
      onClose={submitting ? undefined : onClose}
      maxWidth="sm"
      fullWidth
      data-testid="species-group-unflag-dialog"
    >
      <DialogTitle>{t('library.speciesGroup.unflagDialogTitle', { name: speciesLabel })}</DialogTitle>
      <DialogContent dividers>
        {loading ? (
          <Stack sx={{ alignItems: 'center', py: 3 }}>
            <CircularProgress size={28} aria-label={t('common:messages.loading')} />
          </Stack>
        ) : loadFailed || !preview ? (
          <Alert severity="error">{t('library.speciesGroup.unflagLoadError')}</Alert>
        ) : (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {hasDependents
                ? t('library.speciesGroup.unflagHasDependentsIntro', { count: preview.total_dependent_count })
                : t('library.speciesGroup.unflagNoDependentsIntro')}
            </Typography>

            {preview.member_species.length > 0 ? (
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                  {t('library.speciesGroup.unflagMembersHeading', { count: preview.member_species.length })}
                </Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {preview.member_species.map((member) => (
                    <Chip key={member.id} size="small" label={member.display_name || member.name} />
                  ))}
                </Box>
              </Box>
            ) : null}

            {preview.library_relations.length > 0 ? (
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                  {t('library.speciesGroup.unflagLibraryHeading', { count: preview.library_relation_count })}
                </Typography>
                <List dense disablePadding data-testid="unflag-library-relations">
                  {preview.library_relations.map((rel, index) => (
                    <ListItem key={`${rel.public_crop_id}-${index}`} disableGutters>
                      <ListItemText
                        primary={`${rel.display_name} (${t(rel.kind === 'good' ? 'companions.goodColumn' : 'companions.badColumn')})`}
                        secondary={t('library.speciesGroup.unflagSplitLibraryCount', { count: rel.split_species_count })}
                      />
                    </ListItem>
                  ))}
                </List>
              </Box>
            ) : null}

            {preview.project_relations.length > 0 ? (
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                  {t('library.speciesGroup.unflagProjectHeading', { count: preview.project_relation_count })}
                </Typography>
                <List dense disablePadding data-testid="unflag-project-relations">
                  {preview.project_relations.map((rel, index) => (
                    <ListItem key={`project-rel-${index}`} disableGutters>
                      <ListItemText
                        primary={`${rel.source_species_display_name ?? t('library.speciesGroup.unflagCustomProjectCrop')} (${t(rel.kind === 'good' ? 'companions.goodColumn' : 'companions.badColumn')})`}
                        secondary={rel.target_crop_count > 0
                          ? t('library.speciesGroup.unflagSplitProjectCount', { count: rel.target_crop_count })
                          : t('library.speciesGroup.unflagProjectFallbackText')}
                      />
                    </ListItem>
                  ))}
                </List>
              </Box>
            ) : null}
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button type="button" onClick={onClose} variant="outlined" disabled={submitting}>
          {t('library.moderation.cancel')}
        </Button>
        <DisabledActionTooltip title={submitting ? t('common:disabledReasons.busy') : ''}>
          <Button
            type="button"
            variant="contained"
            color={hasDependents ? 'warning' : 'primary'}
            disabled={loading || loadFailed || !preview || submitting}
            onClick={() => void handleConfirm()}
            data-testid="confirm-unflag-species-group"
          >
            {submitting
              ? t('library.moderation.saving')
              : hasDependents
                ? t('library.speciesGroup.unflagConfirmSplit')
                : t('library.speciesGroup.unflagConfirm')}
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
    </Dialog>
  );
}
